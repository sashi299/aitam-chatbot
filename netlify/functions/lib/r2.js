const { S3Client, GetObjectCommand, PutObjectCommand } = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");

let s3 = null;

function r2Config() {
  return {
    accountId: (process.env.R2_ACCOUNT_ID || "").trim(),
    bucket: (process.env.R2_BUCKET || "aitam-chatbot-docs").trim(),
    accessKeyId: (process.env.R2_ACCESS_KEY_ID || "").trim(),
    secretAccessKey: (process.env.R2_SECRET_ACCESS_KEY || "").trim(),
    ttlSec: Math.max(60, Math.min(3600, Number(process.env.R2_SIGNED_URL_TTL_SEC || 900))),
  };
}

function hasR2() {
  const cfg = r2Config();
  return Boolean(cfg.accountId && cfg.bucket && cfg.accessKeyId && cfg.secretAccessKey);
}

function getClient() {
  const cfg = r2Config();
  if (!hasR2()) {
    throw new Error("Cloudflare R2 credentials are not configured");
  }
  if (!s3) {
    s3 = new S3Client({
      region: "auto",
      endpoint: `https://${cfg.accountId}.r2.cloudflarestorage.com`,
      credentials: {
        accessKeyId: cfg.accessKeyId,
        secretAccessKey: cfg.secretAccessKey,
      },
    });
  }
  return { client: s3, cfg };
}

function sanitizeFilename(name, fallback = "document.pdf") {
  const base = String(name || fallback).split(/[\\/]/).pop() || fallback;
  return base.replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 120) || fallback;
}

async function presignGet(key, opts = {}) {
  if (!key || !hasR2()) return null;
  const { client, cfg } = getClient();
  const params = { Bucket: cfg.bucket, Key: key };
  if (opts.downloadFilename) {
    const safe = sanitizeFilename(opts.downloadFilename, "paper.pdf");
    params.ResponseContentDisposition = `attachment; filename="${safe}"`;
  }
  return getSignedUrl(client, new GetObjectCommand(params), {
    expiresIn: opts.expiresIn || cfg.ttlSec,
  });
}

async function presignPut(key, contentType = "application/octet-stream", expiresIn = 600) {
  const { client, cfg } = getClient();
  const cmd = new PutObjectCommand({
    Bucket: cfg.bucket,
    Key: key,
    ContentType: contentType,
  });
  return getSignedUrl(client, cmd, { expiresIn });
}

module.exports = { hasR2, r2Config, presignGet, presignPut, sanitizeFilename };
