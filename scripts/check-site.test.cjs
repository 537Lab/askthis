const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { test } = require('node:test');

const root = resolve(__dirname, '../site');
const { version } = require('../package.json');
const origin = 'https://537lab.github.io/askthis/';
const installers = {
  'mac-arm64': 'AskThis-' + version + '-arm64.dmg',
  'mac-x64': 'AskThis-' + version + '-x64.dmg',
  'win-x64': 'AskThis-' + version + '-setup-x64.exe',
  'win-arm64': 'AskThis-' + version + '-setup-arm64.exe',
};
const pages = ['index.html', 'en/index.html'].map((file) => ({
  file,
  html: readFileSync(resolve(root, file), 'utf8'),
  url: new URL(file === 'index.html' ? './' : 'en/', origin),
}));

for (const { file, html, url } of pages) {
  test(file + ': four installers use the current release and original filename structure', () => {
    const links = [...html.matchAll(/<a\b[^>]*\bdata-download="([^"]+)"[^>]*>/g)];
    assert.equal(links.length, 4);
    assert.deepEqual(links.map(([, platform]) => platform).sort(), Object.keys(installers).sort());
    for (const [tag, platform] of links) {
      assert.equal(tag.match(/\bhref="([^"]+)"/)[1],
        'https://github.com/537Lab/askthis/releases/download/v' + version + '/' + installers[platform]);
    }
    const versions = [...html.matchAll(/\bv(\d+\.\d+\.\d+)\b/g)].map(([, value]) => value);
    assert.ok(versions.length > 0);
    assert.deepEqual([...new Set(versions)], [version]);
  });

  test(file + ': every HTML link has valid URL format and internal fragments', () => {
    const links = [...html.matchAll(/\b(?:href|src)="([^"]*)"/g)].map(([, value]) => value);
    links.push(...[...html.matchAll(/<meta\b[^>]*(?:property|name)="(?:og:url|og:image|twitter:image)"[^>]*content="([^"]*)"/g)]
      .map(([, value]) => value));
    assert.ok(links.length > 0);
    for (const value of links) {
      assert.ok(value.length > 0, 'empty URL');
      assert.doesNotMatch(value, /[\s\\<>"\u0000-\u001f\u007f]/, value);
      assert.doesNotThrow(() => decodeURI(value), value);
      const target = new URL(value, url);
      assert.equal(target.protocol, 'https:', value);
      assert.equal(target.username + target.password + target.port + target.search, '', value);
      if (value.startsWith('https:')) {
        assert.equal(value, target.href, value);
        assert.ok(['github.com', '537lab.github.io'].includes(target.hostname), value);
      } else {
        assert.doesNotMatch(value, /^(?:\/|[a-z][a-z\d+.-]*:)/i, value);
        assert.ok(target.pathname.startsWith('/askthis/'), value);
      }
      if (target.origin === new URL(origin).origin) {
        assert.ok(target.pathname.startsWith('/askthis/'), value);
        if (target.hash) {
          const destination = pages.find((page) => page.url.pathname === target.pathname);
          assert.ok(destination, value);
          assert.ok([...destination.html.matchAll(/\bid="([^"]+)"/g)]
            .some(([, id]) => id === decodeURIComponent(target.hash.slice(1))), value);
        }
      }
    }
  });

  test(file + ': language links and canonical metadata retain the project path', () => {
    assert.ok(html.includes('<link rel="canonical" href="' + url.href + '">'));
    const links = [...html.matchAll(/<a\b[^>]*\bdata-language-link[^>]*>/g)];
    assert.equal(links.length, 2);
    for (const [tag] of links) {
      const href = tag.match(/\bhref="([^"]+)"/)[1];
      assert.equal(new URL(href, url).href, pages.find((page) => page.file !== file).url.href);
    }
  });
}

test('documentation identifies the current download release and keeps screenshot provenance', () => {
  const readme = readFileSync(resolve(root, 'README.md'), 'utf8');
  assert.ok(readme.includes('这是 AskThis v' + version));
  assert.ok(readme.includes('**AskThis v' + version + '**'));
  assert.ok(readme.includes('asset-provenance.json'));
  assert.ok(readme.includes('v0.1.5'));
});
