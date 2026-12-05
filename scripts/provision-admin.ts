import 'reflect-metadata';
import 'dotenv/config';
import bcrypt from 'bcrypt';
import { z } from 'zod';
import { PrismaClient } from '@prisma/client';
import { container } from '../src/config/container';

async function main() {
  const prisma = container.get<PrismaClient>('PrismaClient');
  try {
    if (process.env.ADMIN_CREATE_CONFIRM_DATABASE !== new URL(process.env.DATABASE_URL || '').pathname.slice(1))
      throw new Error('Explicit target database confirmation is required');
    const data = z.object({ email: z.string().trim().email(), firstName: z.string().trim().min(2), lastName: z.string().trim().min(2),
      password: z.string().min(14).regex(/[a-z]/).regex(/[A-Z]/).regex(/\d/).regex(/[^a-zA-Z0-9]/),
    }).parse({ email: process.env.ADMIN_EMAIL, firstName: process.env.ADMIN_FIRST_NAME, lastName: process.env.ADMIN_LAST_NAME, password: process.env.ADMIN_BOOTSTRAP_PASSWORD });
    const email = data.email.toLowerCase();
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) throw new Error('An account already exists with this email. No account was changed.');
    const password = await bcrypt.hash(data.password, 12);
    delete process.env.ADMIN_BOOTSTRAP_PASSWORD;
    const admin = await prisma.$transaction(async tx => {
      const user = await tx.user.create({ data: { email, username: email, firstName: data.firstName, lastName: data.lastName, password, role: 'admin' } });
      await tx.whatsAppAudit.create({ data: { actorId: user.id, action: 'admin_provisioned_by_operator', entityId: String(user.id) } });
      return user;
    });
    console.log(`Admin account created. User ID: ${admin.id}. Sign in using the normal website login.`);
  } finally { await prisma.$disconnect(); }
}
main().catch(() => { console.error('Admin creation failed. Check required ADMIN_* values, password strength, duplicate email and database migration status.'); process.exitCode = 1; });
