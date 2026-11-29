import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const raiz = path.join(import.meta.dirname, '..');
const leer = f => fs.readFileSync(path.join(raiz, f), 'utf8');
const listar = (dir, ext) =>
  fs.readdirSync(path.join(raiz, dir), { withFileTypes: true })
    .flatMap(e => e.isDirectory() ? listar(path.join(dir, e.name), ext)
                 : e.name.endsWith(ext) ? [path.join(dir, e.name)] : []);

describe('despliegue', () => {
  const sw = leer('service-worker.js');
  const enCache = [...sw.matchAll(/'\.\/([^']+)'/g)].map(m => m[1]);

  it('la versión de version.js y la caché del service worker son la misma', () => {
    const build = leer('js/version.js').match(/window\.BUILD = 'v(\d+)'/)?.[1];
    const cache = sw.match(/CACHE_NAME = '[a-z-]+-v(\d+)'/)?.[1];
    expect(build).toBeTruthy();
    expect(cache).toBe(build);
  });

  it('todo archivo de js/, css/ y tabs/ está en la lista de precarga', () => {
    const archivos = [...listar('js', '.js'), ...listar('css', '.css'), ...listar('tabs', '.html')]
      .map(f => f.split(path.sep).join('/'));
    const faltan = archivos.filter(f => !enCache.includes(f));
    expect(faltan).toEqual([]);
  });

  it('la lista de precarga no apunta a archivos que no existen', () => {
    const sobran = enCache.filter(f => !fs.existsSync(path.join(raiz, f)));
    expect(sobran).toEqual([]);
  });

  it('supabase-js va fijado en js/vendor, no desde una CDN sin versión', () => {
    const html = leer('latest-report.html');
    expect(html).toMatch(/src="js\/vendor\/supabase-js-\d+\.\d+\.\d+\.js"/);
    expect(html).not.toMatch(/cdn\.jsdelivr\.net\/npm\/@supabase/);
  });

  it('el service worker revalida los archivos propios', () => {
    expect(sw).toMatch(/cache:\s*'no-cache'/);
  });
});
