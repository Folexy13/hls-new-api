import { NextFunction, Request, Response, Router } from 'express';
import { Container } from 'inversify';
import { PrismaClient } from '@prisma/client';
import { z, ZodError } from 'zod';
import { AuthGuard } from '../middlewares/auth.guard';
import { AuthenticatedRequest } from '../types/auth.types';
import { ResponseUtil } from '../utilities/response.utility';
import { VoucherService } from '../services/voucher.service';

export function createVoucherRoutes(container: Container, admin = false) {
  const router = Router();
  const service = new VoucherService(container.get<PrismaClient>('PrismaClient'));
  const actor = (req: Request) => (req as AuthenticatedRequest).user.id;
  const id = (req: Request) => z.coerce.number().int().positive().parse(req.params.id);
  const run = (fn: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    try { await fn(req, res); } catch (error) {
      if (error instanceof ZodError) return ResponseUtil.error(res, 'Invalid voucher request.', 400);
      next(error);
    }
  };
  router.use(container.get(AuthGuard).verify());
  router.use(async (req, _res, next) => {
    try { await service.authorize(actor(req), admin ? 'admin' : 'benfek'); next(); } catch (error) { next(error); }
  });
  if (!admin) {
    router.get('/summary', run(async (req, res) => ResponseUtil.success(res, await service.summary(actor(req)))));
    router.get('/tasks', run(async (req, res) => ResponseUtil.success(res, await service.tasks(actor(req)))));
    router.get('/tasks/:id', run(async (req, res) => ResponseUtil.success(res, await service.task(actor(req), id(req)))));
    router.post('/tasks/:id/open', run(async (req, res) => ResponseUtil.success(res, await service.open(actor(req), id(req)))));
    router.post('/tasks/:id/submit', run(async (req, res) => {
      const data = z.object({ handle: z.string().trim().min(1).max(100).refine(value => value.replace(/^@/, '').trim().length > 0), confirmed: z.literal(true) }).strict().parse(req.body);
      const key = z.string().min(8).max(191).parse(req.get('Idempotency-Key'));
      return ResponseUtil.success(res, await service.submit(actor(req), id(req), data.handle, key));
    }));
  } else {
    const taskData = z.object({ platform: z.enum(['TikTok', 'Instagram', 'Facebook', 'tiktok', 'instagram', 'facebook']),
      title: z.string().trim().min(1).max(191), destinationUrl: z.string().url().refine(value => {
        const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password;
      }), endsAt: z.coerce.date(), participantLimit: z.number().int().min(1).max(1000000), isOpen: z.boolean() }).strict();
    router.get('/tasks', run(async (_req, res) => ResponseUtil.success(res, await service.adminTasks())));
    router.post('/tasks', run(async (req, res) => ResponseUtil.success(res, await service.saveTask(actor(req), taskData.parse(req.body)), 'Task created', 201)));
    router.patch('/tasks/:id', run(async (req, res) => ResponseUtil.success(res, await service.saveTask(actor(req), taskData.parse(req.body), id(req)))));
    router.get('/submissions', run(async (_req, res) => ResponseUtil.success(res, await service.submissions())));
    router.post('/submissions/:id/approve', run(async (req, res) => ResponseUtil.success(res, await service.review(actor(req), id(req), true))));
    router.post('/submissions/:id/reject', run(async (req, res) => {
      const { reason } = z.object({ reason: z.string().trim().min(1).max(500) }).strict().parse(req.body);
      return ResponseUtil.success(res, await service.review(actor(req), id(req), false, reason));
    }));
  }
  return router;
}
