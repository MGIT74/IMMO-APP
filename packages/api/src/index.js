import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import path from 'node:path';

import { authRouter } from './routes/auth.js';
import { usersRouter } from './routes/users.js';
import { requireAuth, requireAdmin, requireMenu } from './middleware/auth.js';
import { biensPublicRouter, biensAdminRouter } from './routes/biens.js';
import { leadsPublicRouter, leadsAdminRouter } from './routes/leads.js';
import { likesRouter } from './routes/likes.js';
import { settingsRouter } from './routes/settings.js';
import { uploadsRouter } from './routes/uploads.js';
import { pigeAdminRouter, pigeIngestRouter } from './routes/pige.js';
import { demarrerCronPige } from './pige/cron.js';
import { prisma } from './db.js';
import { installMcp } from './mcp/index.js';

const app = express();

const allowedOrigins = (process.env.CORS_ORIGIN || '').split(',').map((s) => s.trim());
app.use(cors({ origin: allowedOrigins, credentials: true }));
// Limite haute : le payload n8n→ingest (annonces Apify avec photos/texte) dépasse 100 KB
app.use(express.json({ limit: '5mb' }));

// Sert les photos uploadées directement (en prod, mettez plutôt Nginx devant ce dossier).
const uploadsRoot = process.env.UPLOADS_DIR || path.resolve('uploads');
app.use('/uploads', express.static(uploadsRoot));

// --- Routes publiques (site vitrine Astro) ---
app.use('/api/biens', biensPublicRouter);
app.use('/api/leads', leadsPublicRouter);
app.use('/api/likes', likesRouter);

// --- Authentification ---
app.use('/api/auth', authRouter);

// --- Routes admin (protégées par JWT, utilisées par l'app React) ---
app.use('/api/admin/biens', requireAuth, requireMenu('biens'), biensAdminRouter);
app.use('/api/admin/leads', requireAuth, requireMenu('demandes'), leadsAdminRouter);
app.use('/api/admin/settings', requireAuth, requireAdmin, settingsRouter);
app.use('/api/admin/users', usersRouter);
app.use('/api/admin/uploads', requireAuth, requireMenu('biens'), uploadsRouter);
app.use('/api/admin/pige', requireAuth, pigeAdminRouter);
app.use('/api/pige', pigeIngestRouter);

// MCP distant et file de validation des emails (administrateurs uniquement).
installMcp(app, { db: prisma, requireAuth, requireAdmin });

app.get('/api/health', (req, res) => res.json({ ok: true }));

demarrerCronPige();

const port = process.env.PORT || 4000;
app.listen(port, () => {
  console.log(`API Immo Listings démarrée sur http://localhost:${port}`);
});
