import 'dotenv/config';
import "reflect-metadata";
import express from "express";
import { config } from "./config/config";
import morgan from "morgan";
import swaggerJSDoc from "swagger-jsdoc";
import swaggerUi from "swagger-ui-express";
import { container } from "./config/container";
import { createRoutes } from "./routes";
import cors from "cors";
import cron from "node-cron";
import axios from "axios";
import { EmailDeliveryService } from "./services/email-delivery.service";
import { NotificationWorkflowService } from './services/notification-workflow.service';
import { WhatsAppInboxWorker } from './services/whatsapp-inbox-worker.service';
const PORT = process.env.PORT || 3000;
const allowedOrigins =config.corsAllowedOrigins;
const app = express();



// Middleware
app.use(morgan("dev")); // Adds HTTP request logging
app.use(express.json({
  verify: (req: any, _res, buf) => {
    req.rawBody = buf;
  },
}));
app.use(
  cors({
    origin: [
      "https://www.hlsnigeria.com",
      "https://hlsnigeria.com",
      "https://testing.hlsnigeria.com",
      "http://localhost:3000",
      "https://localhost:3000",
      "http://localhost:3001",
      "https://localhost:3001",
      "https://hls-testing.netlify.app",
      "http://localhost:3002",
      "https://localhost:3002",
      "http://localhost:7000",
      "https://localhost:7000",
    ],
    methods: ["GET", "POST", "PUT", "DELETE", "PATCH", "OPTIONS"],
    allowedHeaders: ["Content-Type", "Authorization"],
    credentials: true,
  })
);

// Swagger configuration
const swaggerOptions = {
  definition: {
    openapi: "3.0.0",
    info: {
      title: "HLS API ",
      version: "1.0.0",
      description: "API Documentation",
    },
    servers: [
      {
        url:
          process.env.ENVIRONMENT === "dev"
            ? `http://localhost:${PORT}`
            : "https://hls-new-api.onrender.com",
      },
    ],
  },
  apis: ["./src/routes/*.ts", "./src/controllers/*.ts"],
};

const swaggerDocs = swaggerJSDoc(swaggerOptions);
app.use("/doc", swaggerUi.serve, swaggerUi.setup(swaggerDocs));

// Routes
import { logRoutes } from './utilities/routeLogger';
import { ResponseUtil } from './utilities/response.utility';
const apiRouter = createRoutes(container);
app.use("/api/v2", apiRouter);

app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const statusCode = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
  return ResponseUtil.error(res, err?.message || 'Operation failed', statusCode, err);
});

app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
  console.log(`API Documentation available at http://localhost:${PORT}/doc`);
  // Log all registered routes (colorized)
  logRoutes(apiRouter, '/api/v2');

  // Keep Render free instances warm without flooding the app with self-requests.
  cron.schedule('*/10 * * * *', async () => {
    try {
      const baseUrl = process.env.ENVIRONMENT === "dev" 
        ? `http://localhost:${PORT}` 
        : "https://hls-new-api.onrender.com";
      
      // Make a simple GET request to keep the instance alive
      await axios.get(`${baseUrl}/api/v2/ping`, {
        timeout: 5000,
        headers: {
          'User-Agent': 'Keep-Alive-Cron'
        }
      });
      
      console.log(`🏓 Keep-alive ping sent at ${new Date().toISOString()}`);
    } catch (error: any) {
      console.log(`❌ Keep-alive ping failed: ${error?.message || 'Unknown error'}`);
    }
  });

  cron.schedule('*/5 * * * *', async () => {
    try {
      await container.get(EmailDeliveryService).retryPending();
    } catch (error: any) {
      console.error('[EmailDelivery] Retry processing failed:', error?.message || error);
    }
  });

  const workflows = container.get(NotificationWorkflowService);
  const inboxWorker = container.get(WhatsAppInboxWorker);
  cron.schedule('*/15 * * * * *', async () => {
    await inboxWorker.processMessages().catch(() => console.error('[WhatsAppInbox] Message worker failed'));
    await inboxWorker.processAttachments().catch(() => console.error('[WhatsAppInbox] Attachment worker failed'));
  });
  cron.schedule('25 * * * *', async () => {
    await inboxWorker.retention().catch(() => console.error('[WhatsAppInbox] Retention processing failed'));
  });
  cron.schedule('* * * * *', async () => {
    await workflows.processPending().catch(error => console.error('[Notifications] Worker failed', error?.message));
  });
  cron.schedule('15 * * * *', async () => {
    await workflows.scheduleReminders().catch(error => console.error('[Notifications] Reminder scheduling failed', error?.message));
  });

  console.log('🕒 Keep-alive cron job started (runs every 6 seconds)');
});
