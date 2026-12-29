import { logError, logWarning } from '../utilities/safe-logger.utility';
import { injectable, inject } from "inversify";
import bcrypt from "bcrypt";
import jwt from "jsonwebtoken";
import { PrismaClient } from "@prisma/client";
import { LoginUserDTO, RegisterUserDTO, RegisterBenfekDTO, RegisterUnreferredBenfekDTO } from "../DTOs/auth.dto";
import AuthRepositoryImpl from "../repositories/auth.repo";
import { ConflictError, UnauthorizedError, ForbiddenError } from "../utilities/errors";
import { config } from "../config/config";
import { NotificationService } from "../services/notification.service";
import { EmailService } from "./email.service";
import crypto from "crypto";
import { normalizeEmail, normalizePhone } from "../utilities/contact-normalizer.utility";
import { ensureOperationalQuizCodeForBenfek } from "../utilities/benfek-link.utility";
import { EmailDeliveryService } from "./email-delivery.service";
import { NotificationWorkflowService } from './notification-workflow.service';
import { VoucherService } from './voucher.service';

const HLS_PHARMACY_NAME = "HLS Pharmacy";

const resolveDefaultPharmacyFromPrincipal = (principal?: {
  profession?: string | null;
  currentPlaceOfWork?: string | null;
  phone?: string | null;
  whatsappNumber?: string | null;
  referPharmacy?: boolean | null;
  referredPharmacyName?: string | null;
  referredPharmacyPhone?: string | null;
}) => {
  const profession = principal?.profession?.trim().toLowerCase() || "";

  if (profession === "hls ap") {
    return {
      preferredPharmacyName: HLS_PHARMACY_NAME,
      preferredPharmacyPhone: null,
    };
  }

  if (profession === "pharmacist" && principal?.currentPlaceOfWork?.trim()) {
    return {
      preferredPharmacyName: principal.currentPlaceOfWork.trim(),
      preferredPharmacyPhone: principal.phone?.trim() || principal.whatsappNumber?.trim() || null,
    };
  }

  if (profession !== "pharmacist" && principal?.referPharmacy && principal.referredPharmacyName?.trim()) {
    return {
      preferredPharmacyName: principal.referredPharmacyName.trim(),
      preferredPharmacyPhone: principal.referredPharmacyPhone?.trim() || null,
    };
  }

  return {
    preferredPharmacyName: null,
    preferredPharmacyPhone: null,
  };
};

@injectable()
export class AuthService {
  constructor(
    @inject(AuthRepositoryImpl) private authRepository: AuthRepositoryImpl,
    @inject('PrismaClient') private prisma: PrismaClient,
    @inject(NotificationService) private notificationService: NotificationService,
    @inject(EmailService) private emailService: EmailService,
    @inject(EmailDeliveryService) private emailDeliveryService: EmailDeliveryService,
    @inject(NotificationWorkflowService) private workflows: NotificationWorkflowService
  ) {}

  async register(data: RegisterUserDTO) {
    if (!['benfek', 'principal', 'wholesaler', 'pharmacy', 'researcher'].includes(data.role))
      throw new ForbiddenError('This role cannot be registered publicly');
    const email = normalizeEmail(data.email);
    const phone = normalizePhone(data.phone);
    const existingUser = await this.authRepository.findUserByEmail(email);
    if (existingUser) {
      throw new ConflictError("Email address is already registered.");
    }

    if (phone) {
      const existingPhone = await this.authRepository.findUserByPhone(phone);
      if (existingPhone) {
        throw new ConflictError("Phone number is already registered.");
      }
    }

    const hashedPassword = await bcrypt.hash(data.password, 10);
    const user = await this.authRepository.createUser({
      ...data,
      email,
      phone: phone || undefined,
      password: hashedPassword,
    });

    if (user.role === "principal") {
      await this.emailService.notifyAdmin(
        "New Principal Registration",
        "Registered principal details",
        [
          { label: "Name", value: `${user.firstName || ''} ${user.lastName || ''}`.trim() },
          { label: "Email", value: user.email },
          { label: "Phone", value: user.phone },
          { label: "Role", value: user.role }
        ]
      ).catch((error: unknown) => logError('Background operation failed', error));

      await this.emailService.sendPrincipalWelcomeEmail(
        user.email,
        `${user.firstName || ''} ${user.lastName || ''}`.trim()
      ).catch((error: unknown) => logError('Background operation failed', error));
    }

    return this.createAuthResponse(user);
  }

  async login(data: LoginUserDTO) {
    const user = await this.authRepository.findUserByEmail(normalizeEmail(data.email));
    if (!user) {
      throw new UnauthorizedError("Invalid email or password.");
    }

    const isPasswordValid = await bcrypt.compare(data.password, user.password);
    if (!isPasswordValid) {
      throw new UnauthorizedError("Invalid email or password.");
    }

    if (user.role === "benfek") {
      await ensureOperationalQuizCodeForBenfek(this.prisma, {
        id: user.id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        phone: user.phone,
      }).catch((error) => {
        logError("Failed to auto-link benfek quiz code on login:", error);
      });
    }

    return this.createAuthResponse(user);
  }

  async refreshToken(refreshToken: string) {

    const user = await this.authRepository.findUserByRefreshToken(refreshToken);
    if (!user) {
      logWarning("Refresh token not found in database");
      throw new UnauthorizedError("Invalid refresh token");
    }


    const newAccessToken = this.generateAccessToken(user);
    const newRefreshToken = this.generateRefreshToken(user);

    await this.authRepository.invalidateRefreshToken(refreshToken);
    await this.authRepository.saveRefreshToken(user.id, newRefreshToken);

    return {
      user: {
        id: user.id,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: user.role,
        researcherType: (user as any).researcherType ?? null,
      },
      tokens: {
        accessToken: newAccessToken,
        refreshToken: newRefreshToken,
      },
    };
  }

  async logout(refreshToken: string) {
    await this.authRepository.invalidateRefreshToken(refreshToken);
  }

  async forgotPassword(email: string) {
    const normalizedEmail = normalizeEmail(email);
    const user = await this.authRepository.findUserByEmail(normalizedEmail);
    // Same reply either way, so nobody can learn who has an account.
    if (!user) return;

    // Invalidate existing tokens first by updating the password slightly, or relying on something bound to the current state.
    // However, generating a one-time token bound to the current password hash works best.
    const secret = config.jwtSecret + user.password; // Token becomes invalid immediately if password is changed

    // Generate magic link token (short-lived JWT - 15 minutes max)
    const resetToken = jwt.sign(
      { userId: user.id },
      secret,
      { expiresIn: "15m" }
    );
    
    // Send email using EmailService
    // Not awaited: a slower or failed reply would also reveal that the account exists.
    void this.emailService.sendMagicLink(normalizedEmail, resetToken)
      .catch((error: unknown) => logError('Password reset email failed', error));
  }

  async resetPassword(token: string, newPassword?: string) {
    // We decode first without verifying to get the userId, so we can fetch the user's current password hash
    const decodedUnverified = jwt.decode(token) as { userId: number } | null;
    if (!decodedUnverified || !decodedUnverified.userId) {
      throw new UnauthorizedError("Invalid reset token.");
    }

    const user = await this.authRepository.findUserById(decodedUnverified.userId);
    if (!user) {
      throw new UnauthorizedError("User not found.");
    }

    const secret = config.jwtSecret + user.password;

    let decoded: any;
    try {
      decoded = jwt.verify(token, secret);
    } catch (e) {
      throw new UnauthorizedError("Invalid, expired, or already used reset token.");
    }

    if (newPassword) {
      const hashedPassword = await bcrypt.hash(newPassword, 10);
      await this.authRepository.updateUserPassword(user.id, hashedPassword);
    }
    
    // Return a fresh set of tokens if they clicked the magic link to just login
    return this.createAuthResponse(user);
  }

  async registerBenfek(data: RegisterBenfekDTO) {
    const email = normalizeEmail(data.email);
    const existingUser = await this.authRepository.findUserByEmail(email);
    if (existingUser) {
      throw new ConflictError("Email address is already registered.");
    }

    const existingUsername = await this.authRepository.findUserByUsername(data.username);
    if (existingUsername) {
      throw new ConflictError("Username is already taken.");
    }

    const hashedPassword = await bcrypt.hash(data.password, 10);
    const user = await this.authRepository.createUser({
      email,
      username: data.username,
      password: hashedPassword,
      firstName: data.username,
      lastName: data.username,
      role: "benfek"
    });

    // Notify admin
    await this.emailService.notifyAdmin(
      "New Benfek Registration",
      "Complete data Details of registered benfek",
      [
        { label: "Username", value: data.username },
        { label: "Email", value: email },
        { label: "Name", value: `${user.firstName || ''} ${user.lastName || ''}`.trim() || 'N/A' },
        { label: "Role", value: user.role }
      ]
    ).catch((error: unknown) => logError('Background operation failed', error));

    const emailDelivery = await this.emailDeliveryService.sendBenfekWelcome(user);
    return { ...(await this.createAuthResponse(user)), emailDelivery };
  }

  async registerUnreferredBenfek(data: RegisterUnreferredBenfekDTO) {
    const email = normalizeEmail(data.email);
    const phone = normalizePhone(data.phone);
    const existingUser = await this.authRepository.findUserByEmail(email);
    if (existingUser) {
      throw new ConflictError("Email address is already registered.");
    }

    if (phone) {
      const existingPhone = await this.authRepository.findUserByPhone(phone);
      if (existingPhone) {
        throw new ConflictError("Phone number is already registered.");
      }
    }

    const linkedQuizCode = data.quizCode
      ? await this.prisma.quizCode.findUnique({
          where: { code: data.quizCode },
          include: {
            creator: {
              select: {
                firstName: true,
                lastName: true,
                email: true,
                profession: true,
                currentPlaceOfWork: true,
                phone: true,
                whatsappNumber: true,
                referPharmacy: true,
                referredPharmacyName: true,
                referredPharmacyPhone: true,
              },
            },
          },
        })
      : null;
    const codeUsed = "This referral code has already been used. Sign in instead, or ask your pharmacy for a new code.";
    if (linkedQuizCode?.usedBy != null) throw new ConflictError(codeUsed);
    const defaultPharmacy = resolveDefaultPharmacyFromPrincipal(linkedQuizCode?.creator);

    const hashedPassword = await bcrypt.hash(data.password, 10);
    const user = await this.authRepository.createUser({
      email,
      username: email,
      password: hashedPassword,
      firstName: data.firstName,
      lastName: data.lastName,
      phone: phone || undefined,
      role: "benfek",
      preferredPharmacyName: defaultPharmacy.preferredPharmacyName || undefined,
      preferredPharmacyPhone: defaultPharmacy.preferredPharmacyPhone || undefined,
    });

    let operationalQuizCode = null;

    if (data.quizCode) {
      const linked = await this.prisma.$transaction(async tx => {
        const result = await tx.quizCode.updateMany({
          where: {
            code: data.quizCode,
            OR: [{ usedBy: null }, { usedBy: user.id }],
          },
          data: {
            usedBy: user.id,
            isUsed: true,
            usedAt: new Date(),
          },
        });
        if (result.count === 1 && linkedQuizCode?.usedBy == null && linkedQuizCode?.preferenceBudget != null)
          await this.workflows.enqueueAssessmentCompleted(linkedQuizCode.id, tx);
        return result;
      });
      // Someone else registered with the same code at the same moment.
      if (linkedQuizCode && linked.count === 0) {
        await this.prisma.user.delete({ where: { id: user.id } });
        throw new ConflictError(codeUsed);
      }
      operationalQuizCode = await this.prisma.quizCode.findUnique({
        where: { code: data.quizCode },
        select: {
          code: true,
        },
      });
      // The standalone quiz is submitted before the Benfek account exists.
      if (linked.count === 1 && linkedQuizCode?.usedBy == null && linkedQuizCode?.preferenceBudget != null) {
        await this.notificationService.sendAssessmentCompletedMessage({
          email: user.email,
          benfekName: user.firstName || linkedQuizCode.benfekName,
        }).catch(error => logError("[AuthService] Assessment notification failed", error));
      }
    } else {
      operationalQuizCode = await ensureOperationalQuizCodeForBenfek(this.prisma, {
        id: user.id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        phone: user.phone,
      });
      await new VoucherService(this.prisma)
        .issueRegistrationReward(user.id)
        .catch(error => logError("[Voucher] Unreferred registration reward failed", error));
    }

    await this.workflows.syncPharmacySelection(user.id).catch(error => logError("[Pharmacy] Selection notification failed", error?.message));

    // Notify admin
    await this.emailService.notifyAdmin(
      data.quizCode ? "New Benfek Registration (Referred)" : "New Benfek Registration (Unreferred)",
      "Complete data Details of registered benfek",
      [
        { label: "Username", value: user.username },
        { label: "Email", value: email },
        { label: "Name", value: `${user.firstName || ''} ${user.lastName || ''}`.trim() || 'N/A' },
        { label: "Phone", value: user.phone || 'N/A' },
        { label: "Quiz Code", value: operationalQuizCode?.code || data.quizCode || 'None' },
        { label: "Registration Type", value: data.quizCode ? "Referred" : "Unreferred" },
        { label: "Principal Email", value: linkedQuizCode?.creator?.email || 'N/A' },
      ]
    ).catch((error: unknown) => logError('Background operation failed', error));

    if (data.quizCode && linkedQuizCode?.creator?.email) {
      await this.emailService.notifyRecipient(
        linkedQuizCode.creator.email,
        "Your Referred Benfek Completed Registration",
        "Referred Benfek registration details",
        [
          { label: "Benfek Name", value: `${user.firstName || ''} ${user.lastName || ''}`.trim() || 'N/A' },
          { label: "Benfek Email", value: user.email },
          { label: "Benfek Phone", value: user.phone || 'N/A' },
          { label: "Quiz Code", value: data.quizCode },
          { label: "Principal", value: `${linkedQuizCode.creator.firstName || ''} ${linkedQuizCode.creator.lastName || ''}`.trim() || linkedQuizCode.creator.email },
          { label: "Registered At", value: new Date().toISOString() },
        ]
      ).catch((error: unknown) => logError('Background operation failed', error));
    }

    const emailDelivery = await this.emailDeliveryService.sendBenfekWelcome(user);
    return { ...(await this.createAuthResponse(user)), emailDelivery };
  }

  private async createAuthResponse(user: any) {
    const accessToken = this.generateAccessToken(user);
    const refreshToken = this.generateRefreshToken(user);

    await this.authRepository.saveRefreshToken(user.id, refreshToken);

    const { password, ...userWithoutPassword } = user;
    return {
      user: userWithoutPassword,
      tokens: {
        accessToken,
        refreshToken,
      },
    };
  }

  private generateAccessToken(user: any): string {
    return jwt.sign(
      {
        userId: user.id,
        email: user.email,
        role: user.role,
        researcherType: user.researcherType ?? null,
      },
      config.jwtSecret,
      { expiresIn: "15m" }
    );
  }

  private generateRefreshToken(user: any): string {
    return jwt.sign(
      { userId: user.id },
      config.jwtRefreshSecret,
      { expiresIn: "7d" }
    );
  }
}


