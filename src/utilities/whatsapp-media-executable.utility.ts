import { accessSync, constants } from 'fs';
import { AppError } from './errors';

export function mediaExecutable(tool: 'ffmpeg' | 'ffprobe', configuredPath?: string): string {
  const override = configuredPath?.trim();
  // Old Render values named the system commands. Use bundled binaries for those too.
  if (override && ![tool, `${tool}.exe`].includes(override.toLowerCase())) return override;
  try {
    if (!['linux', 'darwin', 'win32'].includes(process.platform)) throw new Error('Unsupported platform');
    const path: unknown = tool === 'ffmpeg' ? require('ffmpeg-static') : require('ffprobe-static').path;
    if (typeof path !== 'string' || !path) throw new Error('Missing bundled executable');
    accessSync(path, constants.X_OK);
    return path;
  } catch {
    throw new AppError(`Bundled ${tool} is unavailable. Reinstall production dependencies with npm install scripts enabled.`, 503, 'MEDIA_TOOL_UNAVAILABLE');
  }
}
