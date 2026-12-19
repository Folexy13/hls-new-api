import { injectable } from 'inversify';
import { S3Client, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createReadStream, createWriteStream } from 'fs';
import { mkdtemp, rm, stat, readFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join, extname } from 'path';
import { pipeline } from 'stream/promises';
import { Transform } from 'stream';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { createHash } from 'crypto';
import sharp from 'sharp';
import { config } from '../config/config';
import { AppError } from '../utilities/errors';
import { safeFilename } from '../utilities/whatsapp-inbox.utility';
import { mediaExecutable } from '../utilities/whatsapp-media-executable.utility';
import { cloudinaryService } from '../utilities/cloudinary.utility';
import axios from 'axios';

const exec = promisify(execFile);
// Preserve native import for the ESM-only parser in this CommonJS backend.
const loadFileType = new Function('return import("file-type")') as () => Promise<{ fileTypeFromFile(path: string): Promise<{ mime: string; ext: string } | undefined> }>;
const MB = 1024 * 1024;
export const MEDIA_TYPES: Record<string, { kind: string; extension: string; limit: number }> = {
  'image/jpeg': { kind: 'image', extension: 'jpg', limit: 5 * MB },
  'image/png': { kind: 'image', extension: 'png', limit: 5 * MB },
  'image/webp': { kind: 'sticker', extension: 'webp', limit: 500 * 1024 },
  'video/mp4': { kind: 'video', extension: 'mp4', limit: 16 * MB },
  'video/3gpp': { kind: 'video', extension: '3gp', limit: 16 * MB },
  'audio/aac': { kind: 'audio', extension: 'aac', limit: 16 * MB },
  'audio/amr': { kind: 'audio', extension: 'amr', limit: 16 * MB },
  'audio/mpeg': { kind: 'audio', extension: 'mp3', limit: 16 * MB },
  'audio/mp4': { kind: 'audio', extension: 'm4a', limit: 16 * MB },
  'audio/ogg': { kind: 'audio', extension: 'ogg', limit: 16 * MB },
  'text/plain': { kind: 'document', extension: 'txt', limit: 100 * MB },
  'application/pdf': { kind: 'document', extension: 'pdf', limit: 100 * MB },
  'application/msword': { kind: 'document', extension: 'doc', limit: 100 * MB },
  'application/vnd.ms-excel': { kind: 'document', extension: 'xls', limit: 100 * MB },
  'application/vnd.ms-powerpoint': { kind: 'document', extension: 'ppt', limit: 100 * MB },
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': { kind: 'document', extension: 'docx', limit: 100 * MB },
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': { kind: 'document', extension: 'xlsx', limit: 100 * MB },
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': { kind: 'document', extension: 'pptx', limit: 100 * MB },
};

export class RejectedMedia extends AppError {
  constructor(message: string) { super(message, 400, 'MEDIA_REJECTED'); }
}

@injectable()
export class WhatsAppMediaService {
  private cloud = cloudinaryService;
  private s3 = new S3Client({ region: config.aws.region });
  isConfigured() { return this.cloud.isConfigured(); }
  private cloudReady() {
    if (!this.isConfigured()) throw new AppError('Configure CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET for attachments', 503, 'CLOUDINARY_NOT_CONFIGURED');
  }
  private bucket() {
    if (!config.whatsapp.mediaBucket) throw new AppError('Configure AWS_S3_BUCKET for attachment storage', 503);
    return config.whatsapp.mediaBucket;
  }

  async temp() {
    const directory = await mkdtemp(join(tmpdir(), 'hls-wa-'));
    return { path: join(directory, 'media'), cleanup: () => rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }) };
  }

  async toFile(stream: NodeJS.ReadableStream, path: string, limit = 100 * MB) {
    let size = 0;
    await pipeline(stream, new Transform({ transform(chunk, _encoding, callback) {
      size += chunk.length;
      callback(size > limit ? new RejectedMedia('Attachment is too large') : null, chunk);
    } }), createWriteStream(path, { flags: 'wx' }));
  }

  async put(key: string, path: string, mimeType: string, filename?: string) {
    this.cloudReady();
    const mime = mimeType.split(';', 1)[0].trim().toLowerCase();
    // Staged browser recordings need their container extension before conversion to OPUS.
    let extension: string | undefined = MEDIA_TYPES[mime]?.extension || ({
      'audio/webm': 'webm', 'video/webm': 'webm', 'audio/x-m4a': 'm4a', 'audio/opus': 'ogg',
    } as Record<string, string>)[mime];
    if (!extension) {
      const detected = await (await loadFileType()).fileTypeFromFile(path);
      extension = detected && (MEDIA_TYPES[detected.mime]?.extension || (detected.ext === 'webm' ? 'webm' : undefined));
      if (!extension && !detected && extname(filename || '').toLowerCase() === '.txt') extension = 'txt';
    }
    if (!extension) throw new RejectedMedia('Unsupported attachment format');
    const publicId = await this.cloud.uploadOriginal(path, `${key}.${extension}`);
    return `cloudinary:${publicId}`;
  }

  async fetch(key: string, path: string) {
    if (key.startsWith('cloudinary:')) {
      this.cloudReady();
      const response = await axios.get(this.cloud.originalDownloadUrl(key.slice(11)), {
        responseType: 'stream', timeout: 120000, maxRedirects: 0,
      });
      await this.toFile(response.data, path);
      return;
    }
    // Legacy references remain readable; all new writes go to Cloudinary.
    const result = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket(), Key: key }));
    if (!result.Body) throw new Error('Stored attachment is unavailable');
    await this.toFile(result.Body as NodeJS.ReadableStream, path);
  }

  async remove(key: string) {
    if (key.startsWith('cloudinary:')) {
      this.cloudReady();
      await this.cloud.deleteOriginal(key.slice(11));
      return;
    }
    await this.s3.send(new DeleteObjectCommand({ Bucket: this.bucket(), Key: key }));
  }

  async access(key: string, filename: string, mimeType: string, inline: boolean) {
    if (key.startsWith('cloudinary:')) {
      this.cloudReady();
      return this.cloud.originalDownloadUrl(key.slice(11), inline);
    }
    return getSignedUrl(this.s3, new GetObjectCommand({ Bucket: this.bucket(), Key: key,
      ResponseContentType: mimeType, ResponseCacheControl: 'private, no-store',
      ResponseContentDisposition: `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(safeFilename(filename))}`,
    }), { expiresIn: 60 });
  }

  async validate(path: string, kind: string, declaredMime: string, filename: string, recording = false) {
    let target = path;
    const detected = await (await loadFileType()).fileTypeFromFile(path);
    let mime = detected?.mime.split(';', 1)[0].trim().toLowerCase() || '';
    if (recording) {
      if (kind !== 'audio' || !['audio/webm', 'video/webm', 'audio/mp4', 'video/mp4', 'audio/x-m4a', 'audio/ogg'].includes(mime))
        throw new RejectedMedia('Unsupported voice recording container');
      target = `${path}.ogg`;
      await exec(mediaExecutable('ffmpeg', config.whatsapp.ffmpegPath), ['-nostdin', '-v', 'error', '-i', path, '-t', '300', '-vn', '-ac', '1', '-c:a', 'libopus', '-f', 'ogg', target],
        { timeout: 120000, maxBuffer: 65536 }).catch(() => { throw new AppError('Voice conversion is unavailable', 503); });
      mime = 'audio/ogg';
      filename = 'voice-note.ogg';
    } else if (!mime && declaredMime === 'text/plain') {
      const content = await readFile(path);
      try { new TextDecoder('utf-8', { fatal: true }).decode(content); } catch { throw new RejectedMedia('Invalid text document'); }
      if (content.includes(0)) throw new RejectedMedia('Invalid text document');
      mime = 'text/plain';
    } else if (mime === 'application/x-cfb' && ['doc', 'xls', 'ppt'].includes(extname(filename).slice(1).toLowerCase())) {
      mime = { '.doc': 'application/msword', '.xls': 'application/vnd.ms-excel', '.ppt': 'application/vnd.ms-powerpoint' }[extname(filename).toLowerCase()]!;
    } else if (mime === 'audio/x-m4a' || (mime === 'video/mp4' && kind === 'audio')) mime = 'audio/mp4';
    else if (mime === 'audio/opus') mime = 'audio/ogg';
    const rule = MEDIA_TYPES[mime];
    const size = (await stat(target)).size;
    if (!rule || rule.kind !== kind || !size || size > rule.limit) throw new RejectedMedia('Unsupported attachment format or size');
    if (kind === 'image' || kind === 'sticker') {
      const metadata = await sharp(await readFile(target), { animated: true, limitInputPixels: 40000000 }).metadata()
        .catch(() => { throw new RejectedMedia('Invalid image'); });
      if (kind === 'sticker' && (metadata.width !== 512 || (metadata.pageHeight || metadata.height) !== 512
        || ((metadata.pages || 1) === 1 && size > 100 * 1024))) throw new RejectedMedia('Stickers must be 512x512; static stickers are limited to 100KB');
    }
    if (kind === 'video' || kind === 'audio') {
      const probe = await exec(mediaExecutable('ffprobe', config.whatsapp.ffprobePath), ['-v', 'error', '-show_streams', '-of', 'json', target], { timeout: 30000, maxBuffer: 262144 })
        .catch(() => { throw new AppError('Media codec validation is unavailable', 503); });
      const streams = JSON.parse(probe.stdout).streams || [];
      const audio = streams.filter((stream: any) => stream.codec_type === 'audio');
      if (kind === 'video' && (!streams.some((stream: any) => stream.codec_type === 'video' && stream.codec_name === 'h264')
        || streams.some((stream: any) => stream.codec_type === 'video' && stream.codec_name !== 'h264')
        || audio.some((stream: any) => stream.codec_name !== 'aac'))) throw new RejectedMedia('Video requires H.264 video and AAC audio');
      if (kind === 'audio' && (!audio.length || streams.some((stream: any) => stream.codec_type === 'video' && !stream.disposition?.attached_pic)
        || (mime === 'audio/ogg' && audio.some((stream: any) => stream.codec_name !== 'opus' || stream.channels !== 1))))
        throw new RejectedMedia('Unsupported audio codec; OGG requires mono OPUS');
    }
    const hash = createHash('sha256'); for await (const chunk of createReadStream(target)) hash.update(chunk);
    const name = `${safeFilename(filename).replace(/\.[^.]+$/, '').slice(0, 150)}.${rule.extension}`;
    return { path: target, mimeType: mime, byteSize: size, sha256: hash.digest('hex'), filename: name };
  }
}
