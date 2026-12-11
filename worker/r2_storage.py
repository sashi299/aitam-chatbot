"""Cloudflare R2 private object storage helper (S3v4 compatible)."""

import os
import re
from pathlib import Path
from typing import Optional

import boto3
from botocore.config import Config
from botocore.exceptions import ClientError


def sanitize_key_part(name: str, fallback: str = "file") -> str:
    base = Path(name or fallback).name
    cleaned = re.sub(r"[^A-Za-z0-9._-]+", "_", base).strip("._")
    return cleaned[:120] or fallback


def archive_key(sha256: str, filename: str) -> str:
    return f"archives/{sha256}/{sanitize_key_part(filename, 'archive.zip')}"


def original_doc_key(sha256: str, filename: str, ext: str = ".pdf") -> str:
    safe = sanitize_key_part(filename, f"document{ext}")
    if "." not in safe and ext:
        safe = f"{safe}{ext}"
    return f"documents/{sha256}/{safe}"


def page_image_key(doc_sha256: str, page_num: int, ext: str = "png") -> str:
    return f"pages/{doc_sha256}/p{page_num:04d}.{ext.lstrip('.')}"


def page_thumb_key(doc_sha256: str, page_num: int, ext: str = "jpg") -> str:
    return f"thumbs/{doc_sha256}/p{page_num:04d}.{ext.lstrip('.')}"


class R2Storage:
    """Thin S3v4 wrapper around a private Cloudflare R2 bucket."""

    def __init__(
        self,
        account_id: Optional[str] = None,
        bucket: Optional[str] = None,
        access_key_id: Optional[str] = None,
        secret_access_key: Optional[str] = None,
    ):
        self.account_id = (account_id or os.getenv("R2_ACCOUNT_ID", "")).strip()
        self.bucket = (bucket or os.getenv("R2_BUCKET", "aitam-chatbot-docs")).strip()
        self.access_key_id = (access_key_id or os.getenv("R2_ACCESS_KEY_ID", "")).strip()
        self.secret_access_key = (secret_access_key or os.getenv("R2_SECRET_ACCESS_KEY", "")).strip()
        self._client = None

    @property
    def is_configured(self) -> bool:
        return bool(self.account_id and self.bucket and self.access_key_id and self.secret_access_key)

    @property
    def client(self):
        if self._client is None:
            if not self.is_configured:
                raise RuntimeError(
                    "Cloudflare R2 credentials missing (require R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY)"
                )
            self._client = boto3.client(
                "s3",
                endpoint_url=f"https://{self.account_id}.r2.cloudflarestorage.com",
                aws_access_key_id=self.access_key_id,
                aws_secret_access_key=self.secret_access_key,
                region_name="auto",
                config=Config(signature_version="s3v4", retries={"max_attempts": 3, "mode": "standard"}),
            )
        return self._client

    def exists(self, key: str) -> bool:
        try:
            self.client.head_object(Bucket=self.bucket, Key=key)
            return True
        except ClientError as exc:
            code = exc.response.get("Error", {}).get("Code", "")
            if code in ("404", "NoSuchKey", "NotFound"):
                return False
            raise

    def put_bytes(self, key: str, data: bytes, content_type: str, cache_control: str = "private, max-age=31536000") -> str:
        if self.exists(key):
            return key
        self.client.put_object(
            Bucket=self.bucket,
            Key=key,
            Body=data,
            ContentType=content_type,
            CacheControl=cache_control,
        )
        return key

    def get_bytes(self, key: str) -> bytes:
        resp = self.client.get_object(Bucket=self.bucket, Key=key)
        return resp["Body"].read()

    def presign_get(self, key: str, expires_in: int = 900, download_filename: Optional[str] = None) -> str:
        params = {"Bucket": self.bucket, "Key": key}
        if download_filename:
            safe_dl = sanitize_key_part(download_filename, "document.pdf")
            params["ResponseContentDisposition"] = f'attachment; filename="{safe_dl}"'
        return self.client.generate_presigned_url("get_object", Params=params, ExpiresIn=expires_in)
