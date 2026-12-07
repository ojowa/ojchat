import 'tsconfig-paths/register';
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { HttpException, HttpStatus, Logger, ValidationPipe } from '@nestjs/common';
import { ExpressAdapter, NestExpressApplication } from '@nestjs/platform-express';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import type { Express, NextFunction, Request, Response } from 'express';
import helmet from 'helmet';
import { join } from 'path';
import { MonolithModule } from './app.module';
import { GatewayExceptionFilter } from './gateway/filters/gateway-exception.filter';
import { RequestIdMiddleware } from './gateway/middleware/request-id.middleware';
import { DeviceInfoMiddleware } from './gateway/middleware/device-info.middleware';
import { AuthMiddleware } from './gateway/middleware/auth.middleware';
import { RequestLoggingInterceptor } from './gateway/interceptors/request-logging.interceptor';
import { TimeoutInterceptor } from './gateway/interceptors/timeout.interceptor';
import { ResponseTransformInterceptor } from './gateway/interceptors/response-transform.interceptor';
import { AuditLogInterceptor } from './gateway/interceptors/audit-log.interceptor';

export async function createApp(expressInstance?: Express): Promise<NestExpressApplication> {
  const logger: ('error' | 'warn' | 'log' | 'debug')[] = ['error', 'warn', 'log', 'debug'];
  const app = expressInstance
    ? await NestFactory.create<NestExpressApplication>(
        MonolithModule,
        new ExpressAdapter(expressInstance),
        { logger },
      )
    : await NestFactory.create<NestExpressApplication>(MonolithModule, { logger });

  // Passenger proxies requests from the local host. Trust only loopback proxies
  // so Express can use their forwarded client IP without trusting arbitrary XFF.
  app.set('trust proxy', 'loopback');
  app.setGlobalPrefix('v1');

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: true },
    }),
  );

  app.useGlobalFilters(new GatewayExceptionFilter());
  app.useGlobalInterceptors(
    app.get(RequestLoggingInterceptor),
    app.get(TimeoutInterceptor),
    app.get(ResponseTransformInterceptor),
    app.get(AuditLogInterceptor),
  );

  // CORS MUST be registered before the auth middleware.
  //
  // Browsers send an OPTIONS preflight WITHOUT the Authorization header and
  // only send the real (credentialed) request after the preflight succeeds.
  // If the auth middleware runs first it rejects that preflight with 401 and
  // no CORS headers, so the browser blocks the actual request outright — the
  // symptom is "the admin panel logs in but no data ever loads".
  app.enableCors({
    origin: (origin: string | undefined, callback: (err: Error | null, allow?: boolean) => void) => {
      const allowedOrigins = [
        process.env.CORS_ORIGIN,
        'https://ojchat.vercel.app',
        'https://admin-web-eta-nine.vercel.app',
        'http://localhost:3013',
      ].filter(Boolean);
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        // Do not throw: an Error here becomes a 500. Returning false omits the
        // CORS headers, which makes the browser block the call cleanly.
        callback(null, false);
      }
    },
    methods: 'GET,HEAD,PUT,PATCH,POST,DELETE,OPTIONS',
    credentials: true,
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Request-Id',
      'X-Platform',
      'X-App-Version',
      'X-Device-Id',
      'X-Timeout',
    ],
  });

  const requestId = new RequestIdMiddleware();
  app.use(requestId.use.bind(requestId));
  const deviceInfo = new DeviceInfoMiddleware();
  app.use(deviceInfo.use.bind(deviceInfo));
  const authMiddleware = new AuthMiddleware();
  app.use(authMiddleware.use.bind(authMiddleware));

  // In the microservice layout the gateway proxy copied the verified user id
  // onto an x-user-id header before forwarding. Here everything is in-process,
  // so do the same bridge so controllers keep reading @Headers('x-user-id').
  // Zero-trust: strip any client-supplied value first, then expose the header
  // only when AuthMiddleware verified a JWT (req.userId is set from the token,
  // never from the request).
  app.use((req: any, _res: unknown, next: () => void) => {
    delete req.headers['x-user-id'];
    if (req.userId) {
      req.headers['x-user-id'] = req.userId;
    }
    next();
  });

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'self'"],
          styleSrc: ["'self'", "'unsafe-inline'"],
          imgSrc: ["'self'", 'data:', 'https:'],
          connectSrc: ["'self'"],
        },
      },
      hsts: {
        maxAge: 31536000,
        includeSubDomains: true,
        preload: true,
      },
    }),
  );

  // WebSocket support (calls-service signalling).
  app.useWebSocketAdapter(new IoAdapter(app));

  // media-service served uploads at /media/files; keep that path under /v1.
  app.useStaticAssets(join(process.cwd(), 'uploads'), { prefix: '/v1/media/files' });

  const config = new DocumentBuilder()
    .setTitle('OJChat API')
    .setDescription('OJChat Dating Platform - single-process monolith (all services in one app)')
    .setVersion('2.0')
    .addBearerAuth()
    .build();

  const document = SwaggerModule.createDocument(app, config);

  // Fix #10 (§4.10): lock Swagger `/docs` in production. Docs are available
  // locally / in staging, and in production only when SWAGGER_ENABLED=true is
  // explicitly set. Otherwise the `/docs` route is never registered so it
  // returns 404 instead of exposing the API surface.
  const isProduction = process.env.NODE_ENV === 'production';
  const swaggerEnabled = process.env.SWAGGER_ENABLED === 'true' || !isProduction;
  if (swaggerEnabled) {
    SwaggerModule.setup('docs', app, document);
  }

  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      return next(err);
    }

    const status = err instanceof HttpException ? err.getStatus() : HttpStatus.INTERNAL_SERVER_ERROR;
    const statusName = HttpStatus[status] as unknown as string | undefined;
    const requestIdHeader = req.headers['x-request-id'];
    const requestId = Array.isArray(requestIdHeader) ? requestIdHeader[0] : requestIdHeader;

    res.status(status).json({
      success: false,
      error: {
        statusCode: status,
        code: statusName ?? 'HTTP_ERROR',
        error: statusName ?? 'Error',
        message: err instanceof Error ? err.message : 'Internal server error',
        timestamp: new Date().toISOString(),
        path: req.originalUrl || req.url,
        method: req.method,
        requestId,
      },
    });
  });

  return app;
}

export async function bootstrap(): Promise<void> {
  const app = await createApp();
  const port = process.env.PORT || 3000;
  await app.listen(port);
  new Logger('Monolith').log(`OJChat monolith running on port ${port}`);
}

// The Vercel serverless entrypoint sets this before requiring the compiled
// bundle so it can reuse createApp() without binding a port.
if (process.env.CONNECTA_SERVERLESS !== '1') {
  void bootstrap();
}
