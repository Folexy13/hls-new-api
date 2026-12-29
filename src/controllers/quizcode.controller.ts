import { logError } from '../utilities/safe-logger.utility';
import { Request, RequestHandler, Response } from 'express';
import { injectable, inject } from 'inversify';
import { BaseController } from './base.controller';
import { QuizCodeRepository, CreateQuizCodeDTO } from '../repositories/quizcode.repository';
import { NotificationService } from '../services/notification.service';
import { EmailService } from '../services/email.service';
import { ResponseUtil } from '../utilities/response.utility';
import { Container } from 'inversify';
import { PrismaClient } from '@prisma/client';
import { CreateQuizCodeSchema, ValidateQuizCodeSchema, UseQuizCodeSchema, CompleteBenfekQuizSchema } from '../DTOs/quiz.dto';
import { formatHealthField } from '../utilities/health-field.utility';
import { AppError } from '../utilities/errors';
import { EmailDeliveryService } from '../services/email-delivery.service';
import { NotificationWorkflowService } from '../services/notification-workflow.service';

@injectable()
export class QuizCodeController extends BaseController {
  constructor(
    container: Container,
    @inject(QuizCodeRepository) private quizCodeRepository: QuizCodeRepository,
    @inject('PrismaClient') private prisma: PrismaClient,
    @inject(NotificationService) private notificationService: NotificationService,
    @inject(EmailService) private emailService: EmailService,
    @inject(EmailDeliveryService) private emailDeliveryService: EmailDeliveryService,
    @inject(NotificationWorkflowService) private workflows: NotificationWorkflowService
  ) {
    super(container);
  }

  /**
   * @swagger
   * /api/v2/quiz-code/create:
   *   post:
   *     summary: Create a new quiz code (Principal only)
   *     tags: [QuizCode]
   *     security:
   *       - bearerAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - benfekName
   *               - benfekPhone
   *             properties:
   *               benfekName:
   *                 type: string
   *               benfekPhone:
   *                 type: string
   *               allergies:
   *                 type: string
   *               scares:
   *                 type: string
   *               familyCondition:
   *                 type: string
   *               medications:
   *                 type: string
   *               hasCurrentCondition:
   *                 type: boolean
   *     responses:
   *       201:
   *         description: Quiz code created successfully
   *       400:
   *         description: Validation error
   *       401:
   *         description: Unauthorized
   *       403:
   *         description: Forbidden - Only principals can create quiz codes
   */
  createQuizCode: RequestHandler = async (req: Request, res: Response) => {
    try {
      const user = (req as any).user;
      
      // Check if user is a principal
      if (user.role !== 'principal') {
        ResponseUtil.error(res, 'Only principals can create quiz codes', 403);
        return;
      }

      const data = CreateQuizCodeSchema.parse(req.body);
      
      const quizCode = await this.quizCodeRepository.create({
        notificationRemindersEnabled: data.notificationRemindersEnabled,
        createdBy: user.id,
        benfekName: data.benfekName,
        benfekEmail: data.benfekEmail,
        benfekPhone: data.benfekPhone,
        benfekAge: data.benfekAge,
        benfekGender: data.benfekGender,
        benfekWeight: data.benfekWeight,
        benfekHeight: data.benfekHeight,
        allergies: data.allergies,
        scares: data.scares,
        familyCondition: data.familyCondition,
        medications: data.medications,
        currentConditions: data.currentConditions,
        hasCurrentCondition: data.hasCurrentCondition ?? Boolean(data.currentConditions?.length),
      });

      // A provider failure must not turn a saved referral into a failed request.
      const [emailResult, whatsappResult] = await Promise.allSettled([
        Promise.resolve().then(() => this.emailDeliveryService.sendBenfekCode(quizCode)),
        Promise.resolve().then(() => this.notificationService.sendBenfekCodeMessage({
          phone: quizCode.benfekPhone,
          benfekName: quizCode.benfekName,
          code: quizCode.code,
        })),
      ]);
      const emailDelivery = emailResult.status === 'fulfilled'
        ? emailResult.value
        : { status: 'failed', sent: false, message: 'Email could not be submitted. Please retry the email invitation.' };
      const whatsapp = whatsappResult.status === 'fulfilled' ? whatsappResult.value : null;
      const accepted = whatsapp?.success === true && !whatsapp.stubbed;
      const whatsappDelivery = {
        status: accepted ? 'accepted' : whatsapp?.stubbed ? 'not_configured' : 'failed',
        accepted,
        message: accepted
          ? 'WhatsApp invitation accepted by the provider; delivery is not yet confirmed.'
          : whatsapp?.stubbed
            ? 'WhatsApp is not configured on this server. No message was sent.'
            : 'WhatsApp invitation could not be submitted.',
        providerMessageId: accepted ? whatsapp?.payload?.messages?.[0]?.id || null : null,
      };
      ResponseUtil.success(res, { ...quizCode, emailDelivery, whatsappDelivery }, 'Quiz code created', 201);
    } catch (error: any) {
      if (error.name === 'ZodError') {
        ResponseUtil.error(res, 'Validation failed', 400, error);
        return;
      }
      if (error instanceof AppError) {
        ResponseUtil.error(res, error.message, error.statusCode, error);
        return;
      }
      ResponseUtil.error(res, 'Failed to create quiz code', 500, error);
    }
  };

  resendBenfekCode: RequestHandler = async (req: Request, res: Response) => {
    try {
      const user = (req as any).user;
      if (user.role !== 'principal') {
        ResponseUtil.error(res, 'Only principals can resend quiz codes', 403);
        return;
      }

      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        ResponseUtil.error(res, 'Invalid quiz code identifier', 400);
        return;
      }

      const quizCode = await this.prisma.quizCode.findFirst({ where: { id, createdBy: user.id } });
      if (!quizCode) {
        ResponseUtil.error(res, 'Quiz code not found', 404);
        return;
      }
      if (quizCode.isUsed) {
        ResponseUtil.error(res, 'This Benfek has already completed registration', 409);
        return;
      }
      if (!quizCode.benfekEmail) {
        ResponseUtil.error(res, 'This Benfek does not have an email address', 400);
        return;
      }

      const emailDelivery = await this.emailDeliveryService.resendBenfekCode(quizCode);
      const message = emailDelivery.sent
        ? 'Quiz code email sent successfully'
        : 'Quiz code email is queued for another delivery attempt';
      ResponseUtil.success(res, { emailDelivery }, message);
    } catch (error) {
      ResponseUtil.error(res, 'Failed to resend quiz code email', 500, error);
    }
  };

  /**
   * @swagger
   * /api/v2/quiz-code/validate:
   *   post:
   *     summary: Validate a quiz code (Public)
   *     tags: [QuizCode]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - code
   *             properties:
   *               code:
   *                 type: string
   *     responses:
   *       200:
   *         description: Quiz code validation result
   *       400:
   *         description: Validation error
   */
  validateQuizCode: RequestHandler = async (req: Request, res: Response) => {
    try {
      const { code } = ValidateQuizCodeSchema.parse(req.body);
      
      const result = await this.quizCodeRepository.validateCode(code.toUpperCase());
      
      if (!result.valid) {
        ResponseUtil.error(res, result.message, 400);
        return;
      }

      // Return quiz code data (without sensitive info)
      const quizCodeData = result.quizCode ? {
        code: result.quizCode.code,
        benfekName: result.quizCode.benfekName,
        benfekEmail: result.quizCode.benfekEmail,
        benfekPhone: result.quizCode.benfekPhone,
        benfekAge: result.quizCode.benfekAge,
        benfekGender: result.quizCode.benfekGender,
        benfekWeight: result.quizCode.basicWeight,
        benfekHeight: result.quizCode.basicHeight,
        createdBy: {
          firstName: result.quizCode.creator.firstName,
          lastName: result.quizCode.creator.lastName,
        },
      } : null;

      ResponseUtil.success(res, { valid: true, quizCode: quizCodeData }, result.message);
    } catch (error: any) {
      if (error.name === 'ZodError') {
        ResponseUtil.error(res, 'Validation failed', 400, error);
        return;
      }
      ResponseUtil.error(res, 'Failed to validate quiz code', 500, error);
    }
  };

  /**
   * @swagger
   * /api/v2/quiz-code/verify-benfek:
   *   post:
   *     summary: Verify a benfek quiz code (Public)
   *     tags: [QuizCode]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - code
   *             properties:
   *               code:
   *                 type: string
   *     responses:
   *       200:
   *         description: Benfek quiz code verified
   *       400:
   *         description: Validation error
   */
  verifyBenfekQuizCode: RequestHandler = async (req: Request, res: Response) => {
    try {
      const { code } = ValidateQuizCodeSchema.parse(req.body);
      const result = await this.quizCodeRepository.validateCode(code.toUpperCase());

      if (!result.valid || !result.quizCode) {
        ResponseUtil.error(res, result.message, 400);
        return;
      }

      const quizCode = result.quizCode;
      const data = {
        code: quizCode.code,
        benfekName: quizCode.benfekName,
        benfekEmail: quizCode.benfekEmail,
        benfekPhone: quizCode.benfekPhone,
        benfekAge: quizCode.benfekAge,
        benfekGender: quizCode.benfekGender,
        benfekWeight: quizCode.basicWeight,
        benfekHeight: quizCode.basicHeight,
        registrationStatus: quizCode.isUsed ? 'registered' : 'not_registered',
        usedAt: quizCode.usedAt
      };

      ResponseUtil.success(res, data, 'Benfek quiz code verified');
    } catch (error: any) {
      if (error.name === 'ZodError') {
        ResponseUtil.error(res, 'Validation failed', 400, error);
        return;
      }
      ResponseUtil.error(res, 'Failed to verify benfek quiz code', 500, error);
    }
  };

  /**
   * @swagger
   * /api/v2/quiz-code/benfek-quiz:
   *   post:
   *     summary: Get quiz payload for a benfek by quiz code (Public)
   *     tags: [QuizCode]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - code
   *             properties:
   *               code:
   *                 type: string
   *     responses:
   *       200:
   *         description: Quiz payload returned
   *       400:
   *         description: Validation error
   */
  getBenfekQuizByCodePublic: RequestHandler = async (req: Request, res: Response) => {
    try {
      const { code } = ValidateQuizCodeSchema.parse(req.body);
      const result = await this.quizCodeRepository.validateCode(code.toUpperCase());

      if (!result.valid || !result.quizCode) {
        ResponseUtil.error(res, result.message, 400);
        return;
      }

      const quizCode = result.quizCode;
      const payload = {
        code: quizCode.code,
        benfekName: quizCode.benfekName,
        benfekEmail: quizCode.benfekEmail,
        benfekPhone: quizCode.benfekPhone,
        benfekWeight: quizCode.basicWeight,
        benfekHeight: quizCode.basicHeight,
        benfekAge: (quizCode as any).benfekAge,
        benfekGender: (quizCode as any).benfekGender,
        registrationStatus: quizCode.isUsed ? 'registered' : 'not_registered',
        quizFields: {
          basics: ['nickname', 'weight', 'height'],
          lifestyle: ['habits', 'funActivities', 'priority'],
          preferences: ['drugForm', 'budget']
        }
      };

      ResponseUtil.success(res, payload, 'Quiz payload retrieved');
    } catch (error: any) {
      if (error.name === 'ZodError') {
        ResponseUtil.error(res, 'Validation failed', 400, error);
        return;
      }
      ResponseUtil.error(res, 'Failed to retrieve quiz payload', 500, error);
    }
  };

  /**
   * @swagger
   * /api/v2/quiz-code/complete:
   *   post:
   *     summary: Complete benfek quiz and register
   *     tags: [QuizCode]
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - code
   *               - basics
   *               - lifestyle
   *               - preferences
   *             properties:
   *               code:
   *                 type: string
   *               basics:
   *                 type: object
   *                 required: [weight, height]
   *                 properties:
   *                   nickname:
   *                     type: string
   *                   weight:
   *                     type: string
   *                   height:
   *                     type: string
   *               lifestyle:
   *                 type: object
   *                 required: [habits, funActivities, priority]
   *                 properties:
   *                   habits:
   *                     type: string
   *                   funActivities:
   *                     type: string
   *                   priority:
   *                     type: string
   *               preferences:
   *                 type: object
   *                 required: [drugForm, budget]
   *                 properties:
   *                   drugForm:
   *                     type: string
   *                   budget:
   *                     type: number
   *     responses:
   *       200:
   *         description: Quiz completed successfully
   *       400:
   *         description: Validation error
   */
  completeBenfekQuiz: RequestHandler = async (req: Request, res: Response) => {
    try {
      const data = CompleteBenfekQuizSchema.parse(req.body);
      const quizCode = await this.quizCodeRepository.findByCode(data.code.toUpperCase());
      if (!quizCode) {
        ResponseUtil.error(res, 'Quiz code not found', 400);
        return;
      }

      const updated = await this.prisma.$transaction(async tx => {
        const completed = await tx.quizCode.update({ where: { code: data.code.toUpperCase() }, data: {
          basicNickname: data.basics.nickname,
          basicWeight: data.basics.weight || quizCode.basicWeight || undefined,
          basicHeight: data.basics.height || quizCode.basicHeight || undefined,
          lifestyleHabits: data.lifestyle.habits,
          lifestyleFun: data.lifestyle.funActivities,
          lifestyleDesires: data.lifestyle.desires,
          lifestylePriority: data.lifestyle.priority,
          preferenceDrugForm: data.preferences.drugForm,
          preferenceBudget: data.preferences.budget,
        } });
        if (quizCode.preferenceBudget == null) await this.workflows.enqueueAssessmentCompleted(completed.id, tx);
        return completed;
      });

      // Email is independent; WhatsApp is dispatched by the durable job above.
      if (quizCode.usedBy && quizCode.preferenceBudget == null) {
        const benfek = await this.prisma.user.findUnique({ where: { id: quizCode.usedBy } });
        if (benfek) {
          await this.notificationService.sendAssessmentCompletedMessage({
            email: benfek.email,
            benfekName: benfek.firstName || data.basics.nickname || 'Benfek'
          }).catch(error => logError("[QuizCodeController] Assessment notification failed", error));
        }
      }

      const principal = await this.prisma.user.findUnique({
        where: { id: quizCode.createdBy },
        select: { firstName: true, lastName: true, email: true, phone: true },
      });

      await this.emailService.notifyAdmin(
        'Benfek Quiz Completed',
        'Benfek quiz completion details',
        [
          { label: 'Quiz Code', value: quizCode.code },
          { label: 'Benfek Name', value: quizCode.benfekName || data.basics.nickname || 'N/A' },
          { label: 'Benfek Email', value: quizCode.benfekEmail },
          { label: 'Benfek Phone', value: quizCode.benfekPhone },
          { label: 'Nickname', value: data.basics.nickname },
          { label: 'Weight', value: data.basics.weight || quizCode.basicWeight },
          { label: 'Height', value: data.basics.height || quizCode.basicHeight },
          { label: 'Budget', value: data.preferences.budget },
          { label: 'Preferred Drug Form', value: data.preferences.drugForm },
          { label: 'Principal', value: principal ? `${principal.firstName || ''} ${principal.lastName || ''}`.trim() : 'N/A' },
          { label: 'Principal Email', value: principal?.email },
          { label: 'Completed At', value: new Date().toISOString() },
        ]
      ).catch((error: unknown) => logError('Background operation failed', error));

      ResponseUtil.success(res, { quizCode: updated }, 'Quiz completed successfully');
    } catch (error: any) {
      if (error.name === 'ZodError') {
        ResponseUtil.error(res, 'Validation failed', 400, error);
        return;
      }
      ResponseUtil.error(res, 'Failed to complete quiz', 500, error);
    }
  };

  /**
   * @swagger
   * /api/v2/quiz-code/use:
   *   post:
   *     summary: Use a quiz code (Benfek only)
   *     tags: [QuizCode]
   *     security:
   *       - bearerAuth: []
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             required:
   *               - code
   *             properties:
   *               code:
   *                 type: string
   *     responses:
   *       200:
   *         description: Quiz code used successfully
   *       400:
   *         description: Validation error
   *       403:
   *         description: Forbidden - Only benfeks can use quiz codes
   */
  useQuizCode: RequestHandler = async (req: Request, res: Response) => {
    try {
      const user = (req as any).user;
      if (user.role !== 'benfek') {
        ResponseUtil.error(res, 'Only benfeks can use quiz codes', 403);
        return;
      }

      const { code } = UseQuizCodeSchema.parse(req.body);
      const validation = await this.quizCodeRepository.validateCode(code.toUpperCase());

      if (!validation.valid) {
        ResponseUtil.error(res, validation.message, 400);
        return;
      }

      const updated = await this.quizCodeRepository.markAsUsed(code.toUpperCase(), user.id);
      ResponseUtil.success(res, updated, 'Quiz code used successfully');
    } catch (error: any) {
      if (error.name === 'ZodError') {
        ResponseUtil.error(res, 'Validation failed', 400, error);
        return;
      }
      ResponseUtil.error(res, 'Failed to use quiz code', 500, error);
    }
  };

  /**
   * @swagger
   * /api/v2/quiz-code/my-codes:
   *   get:
   *     summary: Get quiz codes created by the current principal
   *     tags: [QuizCode]
   *     security:
   *       - bearerAuth: []
   *     parameters:
   *       - in: query
   *         name: page
   *         schema:
   *           type: integer
   *         description: Page number
   *       - in: query
   *         name: limit
   *         schema:
   *           type: integer
   *         description: Items per page
   *     responses:
   *       200:
   *         description: List of quiz codes
   *       401:
   *         description: Unauthorized
   *       403:
   *         description: Forbidden - Only principals can view their codes
   */
  getMyQuizCodes: RequestHandler = async (req: Request, res: Response) => {
    try {
      const user = (req as any).user;
      
      if (user.role !== 'principal') {
        ResponseUtil.error(res, 'Only principals can view quiz codes', 403);
        return;
      }

      const page = parseInt(req.query.page as string) || 1;
      const limit = parseInt(req.query.limit as string) || 10;
      const skip = (page - 1) * limit;

      const result = await this.quizCodeRepository.findByCreator(user.id, skip, limit);

      ResponseUtil.success(res, {
        codes: result.codes,
        pagination: {
          page,
          limit,
          total: result.total,
          totalPages: Math.ceil(result.total / limit),
        },
      }, 'Quiz codes retrieved successfully');
    } catch (error: any) {
      ResponseUtil.error(res, 'Failed to retrieve quiz codes', 500, error);
    }
  };

  /**
   * @swagger
   * /api/v2/quiz-code/benfeks:
   *   get:
   *     summary: Get benfeks created by the current principal (with optional name search)
   *     tags: [QuizCode]
   *     security:
   *       - bearerAuth: []
   *     parameters:
   *       - in: query
   *         name: name
   *         schema:
   *           type: string
   *         description: Benfek name search (partial match)
   *       - in: query
   *         name: page
   *         schema:
   *           type: integer
   *         description: Page number
   *       - in: query
   *         name: limit
   *         schema:
   *           type: integer
   *         description: Items per page
   *     responses:
   *       200:
   *         description: List of benfeks
   *       403:
   *         description: Forbidden - Only principals can view benfeks
   */
  getMyBenfeks: RequestHandler = async (req: Request, res: Response) => {
    try {
      const user = (req as any).user;
      if (user.role !== 'principal') {
        ResponseUtil.error(res, 'Only principals can view benfeks', 403);
        return;
      }

      const name = (req.query.name as string) || (req.query.benfekName as string) || undefined;
      const page = parseInt(req.query.page as string) || 1;
      const limit = parseInt(req.query.limit as string) || 10;
      const skip = (page - 1) * limit;

      const result = await this.quizCodeRepository.findBenfeksByCreator(user.id, name, skip, limit);

      const benfeks = result.codes.map(code => ({
        id: code.id,
        code: code.code,
        benfekName: code.benfekName,
        benfekPhone: code.benfekPhone,
        registrationStatus: code.isUsed ? 'registered' : 'not_registered',
        usedAt: code.usedAt,
        createdAt: code.createdAt,
        allergies: formatHealthField(code.allergies),
        scares: formatHealthField(code.scares),
        familyCondition: formatHealthField(code.familyCondition),
        medications: formatHealthField(code.medications),
        hasCurrentCondition: code.hasCurrentCondition,
        currentConditions: formatHealthField((code as any).currentConditions),
      }));

      ResponseUtil.success(res, {
        benfeks,
        pagination: {
          page,
          limit,
          total: result.total,
          totalPages: Math.ceil(result.total / limit),
        },
      }, 'Benfeks retrieved successfully');
    } catch (error: any) {
      ResponseUtil.error(res, 'Failed to retrieve benfeks', 500, error);
    }
  };

  /**
   * @swagger
   * /api/v2/quiz-code/benfeks/{code}:
   *   get:
   *     summary: Get quiz data for a benfek by code
   *     tags: [QuizCode]
   *     security:
   *       - bearerAuth: []
   *     parameters:
   *       - in: path
   *         name: code
   *         required: true
   *         schema:
   *           type: string
   *     responses:
   *       200:
   *         description: Quiz data retrieved
   *       403:
   *         description: Forbidden - Only principals can view benfek quiz data
   *       404:
   *         description: Quiz code not found
   */
  getBenfekQuizByCode: RequestHandler = async (req: Request, res: Response) => {
    try {
      const user = (req as any).user;
      if (user.role !== 'principal') {
        ResponseUtil.error(res, 'Only principals can view benfek quiz data', 403);
        return;
      }

      const code = ((req.params.code as string) || '').toUpperCase();
      const quizCode = await this.quizCodeRepository.findByCode(code);
      if (!quizCode || quizCode.createdBy !== user.id) {
        ResponseUtil.error(res, 'Quiz code not found', 404);
        return;
      }

      ResponseUtil.success(res, quizCode, 'Quiz data retrieved successfully');
    } catch (error: any) {
      ResponseUtil.error(res, 'Failed to retrieve quiz data', 500, error);
    }
  };

  /**
   * @swagger
   * /api/v2/quiz-code/{id}:
   *   delete:
   *     summary: Delete a quiz code (Principal only)
   *     tags: [QuizCode]
   *     security:
   *       - bearerAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: integer
   *     responses:
   *       200:
   *         description: Quiz code deleted successfully
   *       401:
   *         description: Unauthorized
   *       403:
   *         description: Forbidden
   *       404:
   *         description: Quiz code not found
   */
  deleteQuizCode: RequestHandler = async (req: Request, res: Response) => {
    try {
      const user = (req as any).user;

      if (user.role !== 'principal') {
        ResponseUtil.error(res, 'Only principals can delete quiz codes', 403);
        return;
      }

      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        ResponseUtil.error(res, 'Invalid quiz code identifier', 400);
        return;
      }

      // Another principal's Benfek is reported as missing, so its existence is not revealed.
      const owned = await this.prisma.quizCode.findFirst({ where: { id, createdBy: user.id }, select: { id: true } });
      if (!owned) {
        ResponseUtil.error(res, 'Quiz code not found', 404);
        return;
      }

      await this.quizCodeRepository.delete(id);

      ResponseUtil.success(res, null, 'Quiz code deleted successfully');
    } catch (error: any) {
      if (error.code === 'P2025') {
        ResponseUtil.error(res, 'Quiz code not found', 404);
        return;
      }
      ResponseUtil.error(res, 'Failed to delete quiz code', 500, error);
    }
  };

  /**
   * @swagger
   * /api/v2/quiz-code/{id}:
   *   put:
   *     summary: Update a benfek's health details (Principal only)
   *     tags: [QuizCode]
   *     security:
   *       - bearerAuth: []
   *     parameters:
   *       - in: path
   *         name: id
   *         required: true
   *         schema:
   *           type: integer
   *     requestBody:
   *       required: true
   *       content:
   *         application/json:
   *           schema:
   *             type: object
   *             properties:
   *               allergies:
   *                 type: array
   *                 items:
   *                   type: string
   *               scares:
   *                 type: array
   *                 items:
   *                   type: string
   *               familyCondition:
   *                 type: array
   *                 items:
   *                   type: string
   *               medications:
   *                 type: array
   *                 items:
   *                   type: string
   *               currentConditions:
   *                 type: array
   *                 items:
   *                   type: string
   *               hasCurrentCondition:
   *                 type: boolean
   *     responses:
   *       200:
   *         description: Benfek health details updated successfully
   *       401:
   *         description: Unauthorized
   *       403:
   *         description: Forbidden
   *       404:
   *         description: Quiz code not found
   */
  updateBenfekHealthDetails: RequestHandler = async (req: Request, res: Response) => {
    try {
      const user = (req as any).user;

      if (user.role !== 'principal') {
        ResponseUtil.error(res, 'Only principals can update benfek details', 403);
        return;
      }

      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        ResponseUtil.error(res, 'Invalid quiz code identifier', 400);
        return;
      }

      // Another principal's Benfek is reported as missing, so its existence is not revealed.
      const owned = await this.prisma.quizCode.findFirst({ where: { id, createdBy: user.id }, select: { id: true } });
      if (!owned) {
        ResponseUtil.error(res, 'Quiz code not found', 404);
        return;
      }

      const { allergies, scares, familyCondition, medications, currentConditions, hasCurrentCondition } = req.body;

      const updated = await this.quizCodeRepository.updateBenfekHealthDetails(id, {
        allergies,
        scares,
        familyCondition,
        medications,
        currentConditions,
        hasCurrentCondition,
      });

      ResponseUtil.success(res, updated, 'Benfek health details updated successfully');
    } catch (error: any) {
      if (error.code === 'P2025') {
        ResponseUtil.error(res, 'Quiz code not found', 404);
        return;
      }
      ResponseUtil.error(res, 'Failed to update benfek details', 500, error);
    }
  };
}
