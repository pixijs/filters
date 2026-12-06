const http = require('node:http');
const fs = require('fs-extra');
const path = require('node:path');
const puppeteer = require('puppeteer');
const GIFEncoder = require('gifencoder');
const config = require('./config.json');

const debug = !!process.env.DEBUG_SCREENSHOTS;
const root = path.join(__dirname, '..', '..');
const outputPath = path.join(root, 'screenshots');
const size = { width: 280, height: 140 };
const mimeTypes = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.json': 'application/json',
    '.png': 'image/png',
};

// Serve the repo root so the page can load pixi.js, the built filters and assets
function serve()
{
    const server = http.createServer((req, res) =>
    {
        const file = path.join(root, decodeURIComponent(new URL(req.url, 'http://localhost').pathname));

        if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory())
        {
            res.writeHead(404).end();

            return;
        }
        res.writeHead(200, { 'Content-Type': mimeTypes[path.extname(file)] || 'application/octet-stream' });
        fs.createReadStream(file).pipe(res);
    });

    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function writeGif(anim, frames)
{
    return new Promise((resolve, reject) =>
    {
        const encoder = new GIFEncoder(size.width, size.height);
        const out = fs.createWriteStream(path.join(outputPath, `${anim.filename}.gif`));

        out.on('finish', resolve).on('error', reject);
        encoder.createReadStream().pipe(out);
        encoder.start();
        encoder.setRepeat(0); // 0 for repeat, -1 for no-repeat
        encoder.setDelay(anim.delay || 500); // frame delay in ms
        encoder.setQuality(10); // image quality. 10 is default.
        anim.frames.forEach((frame) => encoder.addFrame(frames[frame]));
        encoder.finish();
    });
}

(async () =>
{
    fs.ensureDirSync(outputPath);
    fs.emptyDirSync(outputPath);

    const server = await serve();
    const frames = {};
    const browser = await puppeteer.launch({
        headless: !debug,
        args: [
            '--no-sandbox',
            // Software-based (CPU) WebGL rendering via SwiftShader, no GPU required
            '--use-gl=angle',
            '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader',
            '--ignore-gpu-blocklist',
            '--disable-gpu-compositing',
        ],
    });

    try
    {
        const page = await browser.newPage();

        await page.setViewport({ width: 800, height: 600 });

        const failure = new Promise((_, reject) => page.on('pageerror', reject));

        await page.exposeFunction('savePng', (filename, base64) =>
            fs.writeFile(path.join(outputPath, `${filename}.png`), Buffer.from(base64, 'base64')));
        await page.exposeFunction('saveFrame', (name, base64) =>
        {
            frames[name] = Buffer.from(base64, 'base64');
        });

        const done = new Promise((resolve) => page.exposeFunction('screenshotsDone', resolve));

        await page.goto(`http://127.0.0.1:${server.address().port}/scripts/screenshots/index.html`);
        await Promise.race([done, failure]);

        for (const anim of config.animations)
        {
            await writeGif(anim, frames);
        }
    }
    finally
    {
        if (!debug)
        {
            await browser.close();
        }
        server.close();
    }
})().catch((err) =>
{
    console.error(err);
    process.exit(1);
});
