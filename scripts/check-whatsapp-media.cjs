require('dotenv').config({ quiet: true });
const { execFileSync } = require('node:child_process');
const { mediaExecutable } = require('../dist/utilities/whatsapp-media-executable.utility');

try {
  for (const [tool, setting] of [['ffmpeg', 'WHATSAPP_FFMPEG_PATH'], ['ffprobe', 'WHATSAPP_FFPROBE_PATH']]) {
    const output = execFileSync(mediaExecutable(tool, process.env[setting]), ['-version'], {
      timeout: 15000, encoding: 'utf8', maxBuffer: 65536, windowsHide: true,
    });
    if (!output.startsWith(`${tool} version`)) throw new Error('Invalid executable');
    process.stdout.write(`${tool}: runtime executable verified\n`);
  }
} catch {
  process.stderr.write('WhatsApp media tools failed verification. Install production dependencies with scripts enabled and check optional executable path overrides.\n');
  process.exitCode = 1;
}
