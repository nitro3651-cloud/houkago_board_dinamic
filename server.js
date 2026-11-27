const path = require('path');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const multer = require('multer');
const rateLimit = require('express-rate-limit');
const { TableClient } = require('@azure/data-tables');
const { BlobServiceClient } = require('@azure/storage-blob');

const app = express();
const PORT = process.env.PORT || 8080;
const STORAGE_CONNECTION_STRING = process.env.STORAGE_CONNECTION_STRING;
const BLOB_CONTAINER = process.env.BLOB_CONTAINER || 'board-images';
const TABLE_NAME = process.env.TABLE_NAME || 'BoardPosts';

let tableClient;
let containerClient;
let storageReady = false;

function getStorageClients() {
  if (!STORAGE_CONNECTION_STRING) throw new Error('STORAGE_CONNECTION_STRING is not configured');
  const blobService = BlobServiceClient.fromConnectionString(STORAGE_CONNECTION_STRING);
  containerClient = blobService.getContainerClient(BLOB_CONTAINER);
  tableClient = TableClient.fromConnectionString(STORAGE_CONNECTION_STRING, TABLE_NAME);
}

async function initializeStorage() {
  getStorageClients();
  await containerClient.createIfNotExists();
  try { await tableClient.createTable(); } catch (err) { if (err.statusCode !== 409 && err.code !== 'TableAlreadyExists') throw err; }
  storageReady = true;
  console.log('Azure Storage initialized');
}

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      frameAncestors: ["'none'"]
    }
  }
}));
app.use(express.static(path.join(__dirname, 'public'), { index: 'index.html', maxAge: '1h' }));

const postLimiter = rateLimit({ windowMs: 60 * 1000, limit: 10, standardHeaders: 'draft-7', legacyHeaders: false,
  message: { error: '投稿が多すぎます。少し待ってから再度お試しください。' } });
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 4 * 1024 * 1024, files: 1, fields: 3 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    if (!allowed.includes(file.mimetype)) return cb(new Error('JPEG、PNG、WebP、GIF画像のみ投稿できます。'));
    cb(null, true);
  }
});

function validImageSignature(buffer, mime) {
  if (mime === 'image/png') return buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
  if (mime === 'image/jpeg') return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  if (mime === 'image/gif') return buffer.length >= 6 && ['GIF87a', 'GIF89a'].includes(buffer.subarray(0, 6).toString());
  if (mime === 'image/webp') return buffer.length >= 12 && buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP';
  return false;
}

function ensureReady(_req, res, next) {
  if (!storageReady) return res.status(503).json({ error: 'ストレージの準備ができていません。Azureの設定を確認してください。' });
  next();
}

app.get('/api/health', (_req, res) => res.json({ ok: storageReady }));

app.get('/api/posts', ensureReady, async (_req, res) => {
  try {
    const all = [];
    for await (const entity of tableClient.listEntities({ queryOptions: { filter: "PartitionKey eq 'posts'" } })) {
      all.push({
        id: entity.rowKey,
        name: entity.name || '匿名',
        title: entity.title || '',
        body: entity.body || '',
        date: entity.createdAt || '',
        imageUrl: entity.blobName ? `/media/${encodeURIComponent(entity.blobName)}` : null
      });
    }
    all.sort((a, b) => b.date.localeCompare(a.date));
    res.json(all.slice(0, 100));
  } catch (err) {
    console.error('GET posts failed:', err);
    res.status(500).json({ error: '投稿一覧を取得できませんでした。' });
  }
});

app.post('/api/posts', postLimiter, ensureReady, upload.single('image'), async (req, res) => {
  let uploadedBlobName = null;
  try {
    const name = String(req.body.name || '').trim().slice(0, 30);
    const title = String(req.body.title || '').trim().slice(0, 80);
    const body = String(req.body.body || '').trim().slice(0, 2000);
    if (!name || !title || !body) return res.status(400).json({ error: 'ニックネーム・タイトル・本文を入力してください。' });

    let imageType = '';
    if (req.file) {
      if (!validImageSignature(req.file.buffer, req.file.mimetype)) {
        return res.status(400).json({ error: '画像の内容を確認できませんでした。対応形式の画像を選んでください。' });
      }
      const extension = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' })[req.file.mimetype];
      uploadedBlobName = `${crypto.randomUUID()}.${extension}`;
      imageType = req.file.mimetype;
      await containerClient.getBlockBlobClient(uploadedBlobName).uploadData(req.file.buffer, {
        blobHTTPHeaders: { blobContentType: imageType, blobCacheControl: 'public, max-age=86400' }
      });
    }

    const createdAt = new Date().toISOString();
    const rowKey = `${Date.now().toString().padStart(13, '0')}_${crypto.randomUUID()}`;
    await tableClient.createEntity({
      partitionKey: 'posts', rowKey, name, title, body, createdAt,
      blobName: uploadedBlobName || '', imageType
    });
    res.status(201).json({ ok: true });
  } catch (err) {
    if (uploadedBlobName) {
      try { await containerClient.deleteBlob(uploadedBlobName); } catch (_) {}
    }
    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({ error: '画像は4MB以下にしてください。' });
    }
    console.error('POST post failed:', err);
    res.status(500).json({ error: '投稿を保存できませんでした。Azureの設定を確認してください。' });
  }
});

app.get('/media/:blobName', ensureReady, async (req, res) => {
  const blobName = req.params.blobName;
  if (!/^[a-f0-9-]{36}\.(jpg|png|webp|gif)$/.test(blobName)) return res.sendStatus(404);
  try {
    const blob = containerClient.getBlobClient(blobName);
    const download = await blob.download();
    res.setHeader('Content-Type', download.contentType || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    if (!download.readableStreamBody) return res.sendStatus(404);
    download.readableStreamBody.pipe(res);
  } catch (err) {
    if (err.statusCode === 404) return res.sendStatus(404);
    console.error('GET media failed:', err);
    res.sendStatus(500);
  }
});

app.use((err, _req, res, _next) => {
  if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') return res.status(413).json({ error: '画像は4MB以下にしてください。' });
  if (err.message && err.message.includes('画像のみ投稿できます')) return res.status(400).json({ error: err.message });
  console.error('Unhandled error:', err);
  res.status(500).json({ error: 'サーバーでエラーが発生しました。' });
});

initializeStorage().catch(err => {
  console.error('Azure Storage initialization failed:', err.message);
  storageReady = false;
});

app.listen(PORT, () => console.log(`Houkago Board listening on port ${PORT}`));
