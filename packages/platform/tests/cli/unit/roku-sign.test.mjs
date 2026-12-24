// signPackage against a local server that answers as the Roku developer web
// server does: digest authentication, the plugin_package form, the package
// download. No device is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { signPackage } from '../../../cli/roku-device.mjs';

const md5 = (text) => createHash('md5').update(text).digest('hex');
const user = 'rokudev';
const devPassword = 'sentinel-dev';
const signingPassword = 'sentinel-signing';
const realm = 'rokudev';
const nonce = 'abc123';
const pkg = Buffer.from('signed package bytes');

/** Whether a request carries a valid digest answer for this server. */
function authorized(request) {
  const header = request.headers.authorization ?? '';
  const field = (name) => new RegExp(name + '="?([^",]+)"?').exec(header)?.[1];
  if (field('Digest username') !== user) return false;
  const ha1 = md5(`${user}:${realm}:${devPassword}`);
  const ha2 = md5(`${request.method}:${request.url}`);
  return (
    field('response') ===
    md5(
      `${ha1}:${nonce}:${field('nc')}:${field('cnonce')}:${field('qop')}:${ha2}`,
    )
  );
}

/**
 * A Roku web server whose plugin_package page is `page` (a status and a
 * body). Records the signing forms it received.
 */
async function roku(t, page) {
  const forms = [];
  const downloads = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    if (!authorized(request)) {
      response.writeHead(401, {
        'www-authenticate': `Digest realm="${realm}", nonce="${nonce}", qop="auth"`,
      });
      return response.end('401 Unauthorized');
    }
    if (request.method === 'POST' && request.url === '/plugin_package') {
      const form = await new Response(Buffer.concat(chunks), {
        headers: { 'content-type': request.headers['content-type'] },
      }).formData();
      forms.push(Object.fromEntries(form));
      response.writeHead(page.status ?? 200, { 'content-type': 'text/html' });
      return response.end(page.body);
    }
    if (
      request.method === 'GET' &&
      request.url === (page.served ?? '/pkgs/P0123abcd.pkg')
    ) {
      downloads.push(request.url);
      response.writeHead(200, { 'content-type': 'application/octet-stream' });
      return response.end(pkg);
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const device = {
    ip: `127.0.0.1:${server.address().port}`,
    user,
    password: devPassword,
  };
  return { device, forms, downloads };
}

const sign = (device) =>
  signPackage(device, { appName: 'demo-app-1.2.3', password: signingPassword });

test('signs with the form rk device package sign sends and downloads the package', async (t) => {
  const { device, forms } = await roku(t, {
    body: '<html><a href="pkgs/P0123abcd.pkg">P0123abcd.pkg</a></html>',
  });
  const before = Date.now();
  assert.deepEqual(await sign(device), pkg);
  assert.equal(forms.length, 1);
  const { pkg_time: time, ...fields } = forms[0];
  assert.deepEqual(fields, {
    mysubmit: 'Package',
    app_name: 'demo-app-1.2.3',
    passwd: signingPassword,
  });
  assert.ok(Number(time) >= before && Number(time) <= Date.now(), time);
});

test('takes the package path from a JSON answer', async (t) => {
  const { device } = await roku(t, {
    body: '{"packages":[{"pkgPath":"\\/pkgs\\/P0123abcd.pkg"}]}',
  });
  assert.deepEqual(await sign(device), pkg);
});

test('fetches a package path with two slashes as the device names it', async (t) => {
  // A packager page that links `pkgs//P<hash>.pkg`. roku-deploy's pattern
  // (`pkgs\/[^\.]+\.pkg`) takes such a link and fetches it as given; so does
  // signPackage.
  for (const body of [
    '<label>Currently Packaged Application:</label><div><font face="Courier"><a href="pkgs//P0123abcd.pkg">P0123abcd.pkg</a> <br> package file (7360 bytes)</font></div>',
    '{"pkgPath":"pkgs\\/\\/P0123abcd.pkg"}',
  ]) {
    const { device, downloads } = await roku(t, {
      body,
      served: '/pkgs//P0123abcd.pkg',
    });
    assert.deepEqual(await sign(device), pkg);
    assert.deepEqual(downloads, ['/pkgs//P0123abcd.pkg']);
  }
});

test('says what the device reported, without the signing password', async (t) => {
  for (const [page, message] of [
    [
      {
        status: 401,
        body: '<font color="red">Failed: Invalid Password.</font>',
      },
      /^The Roku did not accept the signing password\.$/,
    ],
    [
      { body: 'No dev channel installed' },
      /^No developer app is installed on the Roku\.$/,
    ],
    [{ body: 'No signing key is present' }, /^The Roku has no signing key\./],
    [
      {
        body: `<font color="red">Failed: could not package ${signingPassword}</font>`,
      },
      /^The Roku reported: could not package \[hidden\]$/,
    ],
    [
      { body: '<html>Packaged.</html>' },
      /^The Roku did not name a signed package\.$/,
    ],
    [
      { body: '<a href="../etc/passwd.pkg">x</a>' },
      /^The Roku did not name a signed package\.$/,
    ],
    [{ status: 500, body: 'oops' }, /^The Roku answered HTTP 500\.$/],
  ]) {
    const { device } = await roku(t, page);
    await assert.rejects(sign(device), (error) => {
      assert.match(error.message, message);
      assert.doesNotMatch(error.message, /sentinel-signing/);
      return true;
    });
  }
});

test('a wrong developer password is not taken for a signing failure', async (t) => {
  const { device } = await roku(t, { body: 'unused' });
  await assert.rejects(
    sign({ ...device, password: 'wrong' }),
    /^Error: The Roku rejected the developer user name or password\.$/,
  );
});
