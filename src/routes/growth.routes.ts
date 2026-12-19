import { NextFunction, Request, Response, Router } from 'express';
import { Container } from 'inversify';
import { PrismaClient } from '@prisma/client';
import { ZodError } from 'zod';
import { AuthGuard } from '../middlewares/auth.guard';
import { AuthenticatedRequest } from '../types/auth.types';
import { ResponseUtil } from '../utilities/response.utility';
import { AppError } from '../utilities/errors';
import { respondAdminDiagnostic } from '../utilities/admin-diagnostics.utility';
import { GrowthService, growthCsv, growthRange, socialSnapshotInput } from '../services/growth.service';

export function createGrowthRoutes(container: Container) {
  const router = Router(), service = new GrowthService(container.get<PrismaClient>('PrismaClient'));
  const actor = (req: Request) => (req as AuthenticatedRequest).user.id;
  router.use(container.get(AuthGuard).verify());
  router.use(async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    try { await service.authorize(actor(req)); next(); } catch (error) { next(error); }
  });
  const run = (fn: (req: Request, res: Response) => Promise<unknown>) => async (req: Request, res: Response, next: NextFunction) => {
    try { await fn(req, res); } catch (error) {
      if (error instanceof ZodError) return ResponseUtil.error(res, 'Choose valid dates (up to 366 days) or valid snapshot details.', 400);
      if (!(error instanceof AppError) || error.statusCode >= 500) return respondAdminDiagnostic(res, error, 'growth_query');
      next(error);
    }
  };
  router.get('/', run(async (req, res) => ResponseUtil.success(res, await service.overview(growthRange.parse(req.query)))));
  router.get('/export', run(async (req, res) => {
    const range = growthRange.parse(req.query);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="hls-growth-${range.start}-${range.end}.csv"`);
    res.send(growthCsv(await service.overview(range)));
  }));
  router.post('/social-snapshots', run(async (req, res) => ResponseUtil.success(res,
    await service.snapshot(actor(req), socialSnapshotInput.parse(req.body)), 'Snapshot recorded', 201)));
  return router;
}
