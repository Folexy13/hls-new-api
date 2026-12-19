# WhatsApp Attachment Storage

New WhatsApp attachments use the existing backend Cloudinary account. Configure these on each Render backend service:

```ini
CLOUDINARY_CLOUD_NAME=<cloud-name>
CLOUDINARY_API_KEY=<server-api-key>
CLOUDINARY_API_SECRET=<server-api-secret>
```

The frontend image-upload preset alone is not sufficient: inbox processing needs server-side upload, download, and deletion access. Never put the API secret in frontend environment variables.

WhatsApp originals are stored without the product-image resizing and quality transformations, under `whatsapp/pending` and `whatsapp/validated`. They use authenticated raw assets and short-lived signed download links; the existing admin access checks remain in place. Cloudinary account upload-size limits may be lower than WhatsApp's supported limits.

The existing attachment record stores a `cloudinary:` reference. No database migration is required. New inbox media does not require AWS credentials or a WhatsApp S3 bucket. Legacy S3 references still use their existing bucket and credentials for reads, access links, and deletion; no bulk conversion or deletion of existing assets is performed.

Incoming Meta media is downloaded, validated, and saved to Cloudinary. Outgoing media is uploaded to Cloudinary, validated, then uploaded to Meta when sent. Supported file formats, size/codec checks, voice conversion, retries, and safe frontend-console diagnostics remain enabled. Antivirus scanning is not reintroduced.

After deploying backend and frontend, test a small JPG, PDF, voice note, and an incoming attachment. Use Retry processing for a previously failed incoming attachment if Meta still retains its source. Files whose original upload failed must be uploaded again. Unsupported formats such as Scratch `.sb3` projects remain unsupported.
