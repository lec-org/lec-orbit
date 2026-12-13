import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { WindowManager } from '../windows/windowManager';

const mime: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
};
const policy = "default-src 'none'; script-src orbit-pet: 'unsafe-inline'; style-src orbit-pet: 'unsafe-inline'; img-src orbit-pet: data: blob:; connect-src orbit-pet: data: blob:; font-src orbit-pet: data:; base-uri 'none'; form-action 'none'; sandbox allow-scripts;";

export async function petAssetResponse(url: string, manager: Pick<WindowManager, 'resolvePetPackAsset'>): Promise<Response> {
  try {
    const { host, pathname } = new URL(url);
    const [, id, ...parts] = pathname.split('/');
    const file = host === 'pack' && manager.resolvePetPackAsset(id, decodeURIComponent(parts.join('/')));
    if (file) {
      const ext = path.extname(file).toLowerCase();
      const contentType = mime[ext];
      if (!contentType) return new Response(null, { status: 404 });
      return new Response(await readFile(file), { headers: {
        'Content-Type': contentType, 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': policy,
      } });
    }
  } catch (error) {
    if (!(error instanceof URIError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  return new Response(null, { status: 404 });
}
