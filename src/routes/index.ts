import { Router } from 'express';
import { Container } from 'inversify';
import { PingController } from '../controllers/ping.controller';
import { createAuthRoutes } from './auth.routes';
import { createWalletRoutes } from './wallet.routes';
import { createCartRoutes } from './cart.routes';
import { createSupplementRoutes } from './supplement.routes';
import { createPodcastRoutes } from './podcast.routes';
import { createPaystackRoutes } from './paystack.routes';
import { createNutrientTypeRoutes } from './nutrienttype.routes';
import { createQuizCodeRoutes } from './quizcode.routes';
import { createPrincipalRoutes } from './principal.routes';
import { createResearcherRoutes } from './researcher.routes';
import { createBenfekRoutes } from './benfek.routes';
import { createContentRoutes } from './content.routes';
import { createWhatsAppWebhookRoutes } from './whatsapp-webhook.routes';
import { createOperationsRoutes } from './operations.routes';
import { createSupportRoutes } from './support.routes';
import { createAdminInboxRoutes } from './admin-inbox.routes';
import { createVoucherRoutes } from './voucher.routes';
import { createGrowthRoutes } from './growth.routes';

export const createRoutes = (container: Container): Router => {
  const router = Router();
  const pingController = container.get(PingController);

  /**
   * @swagger
   * tags:
   *   name: Health
   *   description: Server health check endpoints
   */
  router.get('/ping', pingController.ping.bind(pingController));
  // Public Meta webhook. Authenticity is verified by token/signature in the controller.
  router.use('/webhooks/whatsapp', createWhatsAppWebhookRoutes(container));
  // Mount auth routes
  router.use('/auth', createAuthRoutes(container));
  // Mount wallet routes
  router.use('/wallet', createWalletRoutes(container));
  // Mount cart routes
  router.use('/cart', createCartRoutes(container));
  // Mount supplement routes
  router.use('/supplements', createSupplementRoutes(container));
  // Mount podcast routes
  router.use('/podcasts', createPodcastRoutes(container));
  // Mount paystack routes
  router.use('/paystack', createPaystackRoutes(container));
  //mount quiz/nutrient route
  router.use('/nutrient-types', createNutrientTypeRoutes(container));
  // Mount quiz code routes
  router.use('/quiz-code', createQuizCodeRoutes(container));
  // Mount principal routes
  router.use('/principals', createPrincipalRoutes(container));
  // Mount researcher routes
  router.use('/researcher', createResearcherRoutes(container));
  // Mount benfek routes
  router.use('/benfek', createBenfekRoutes(container));
  router.use('/content', createContentRoutes(container));
  router.use('/operations', createOperationsRoutes(container));
  router.use('/support', createSupportRoutes(container));
  router.use('/admin/whatsapp', createAdminInboxRoutes(container));
  router.use('/voucher', createVoucherRoutes(container));
  router.use('/admin/voucher', createVoucherRoutes(container, true));
  router.use('/admin/growth', createGrowthRoutes(container));

  return router;
};
