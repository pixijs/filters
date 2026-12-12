/* global PIXI, savePng, saveFrame, screenshotsDone, verifyKawaseBlur */
const { Application, Assets, Container, Sprite, Texture, ...pixi } = PIXI;
const filters = PIXI.filters;

const sourceAssetSize = { width: 640, height: 320 };
const outputOptions = {
    width: 280,
    height: 140,
    border: {
        color: 0xffffff,
        width: 10,
    },
};
const assetPath = '/scripts/screenshots/assets';

// Chunked to avoid call stack limits on large buffers
function toBase64(bytes)
{
    let binary = '';

    for (let i = 0; i < bytes.length; i += 0x8000)
    {
        binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }

    return btoa(binary);
}

async function run()
{
    const config = await (await fetch('/scripts/screenshots/config.json')).json();
    const app = new Application();

    await app.init({
        width: outputOptions.width,
        height: outputOptions.height,
        backgroundColor: outputOptions.border.color,
        autoStart: false,
        // Software rendering (SwiftShader) has no WebGPU adapter, so use WebGL
        preference: 'webgl',
        useBackBuffer: true,
        hello: true,
    });

    await verifyKawaseBlur(app.renderer);

    Assets.addBundle('assets', [
        { alias: 'previewBackground', src: `${assetPath}/preview_background.png` },
        { alias: 'previewFishes', src: `${assetPath}/preview_fishes.png` },
        { alias: 'lightmap', src: `${assetPath}/lightmap.png` },
        { alias: 'displacement', src: `${assetPath}/displacement.png` },
        { alias: 'colormap', src: `${assetPath}/colormap.png` },
    ]);

    const resources = await Assets.loadBundle('assets');
    const { lightmap, colormap } = resources;
    const displacement = new Sprite(resources.displacement);
    const fishes = new Sprite(resources.previewFishes);
    const bg = new Sprite(resources.previewBackground);
    const overlay = new Sprite(Texture.WHITE);

    fishes.scale.set(outputOptions.width / sourceAssetSize.width);
    bg.scale.set(outputOptions.width / sourceAssetSize.width);
    overlay.setSize(outputOptions.width - 60, outputOptions.height - 60);
    overlay.filterArea = new pixi.Rectangle(
        -overlay.width / 2,
        -overlay.height / 2,
        overlay.width,
        overlay.height,
    );
    overlay.anchor.set(0.5);
    overlay.x = outputOptions.width / 2;
    overlay.y = outputOptions.height / 2;

    const preview = new Container();

    preview.addChild(bg, fishes, overlay);
    app.stage.addChild(preview);

    const onlyImages = config.images.filter((obj) => obj.only);
    const images = onlyImages.length ? onlyImages : config.images;

    if (onlyImages.length)
    {
        document.body.classList.add('only');
    }

    for (const obj of images)
    {
        const FilterClass = filters[obj.name] || pixi[obj.name];

        if (!FilterClass)
        {
            throw new Error(`Filter ${obj.name} does not exist`);
        }

        let filter;

        switch (obj.name)
        {
            case 'DisplacementFilter': {
                filter = new FilterClass({ sprite: displacement, scale: 50 });
                break;
            }
            case 'SimpleLightmapFilter': {
                filter = new FilterClass({ lightMap: lightmap });
                break;
            }
            case 'ColorMapFilter': {
                filter = new FilterClass({ colorMap: colormap, nearest: false });
                break;
            }
            default: {
                filter = obj.arguments ? new FilterClass(obj.arguments) : new FilterClass();
            }
        }

        if (obj.options)
        {
            for (const i in obj.options)
            {
                filter[i] = obj.options[i];
            }
        }

        // Call function
        if (obj.func && filter[obj.func])
        {
            filter[obj.func].apply(filter, obj.args);
        }

        // Render the filter
        fishes.filters = null;
        preview.filters = null;
        overlay.filters = null;
        overlay.visible = false;

        if (obj.overlayOnly)
        {
            overlay.filters = [filter];
            overlay.visible = true;
            Object.assign(overlay, obj.overlayOptions);
        }
        else if (obj.fishOnly)
        {
            fishes.filters = [filter];
        }
        else
        {
            preview.filters = [filter];
        }

        if (obj.filename)
        {
            app.render();
            const base64 = await app.renderer.extract.base64(app.stage);
            const img = new Image();

            img.src = base64;
            document.body.appendChild(img);

            await savePng(obj.filename, base64.replace(/^data:image\/png;base64,/, ''));
        }
        else if (obj.frame)
        {
            app.render();
            const canvas = app.renderer.extract.canvas(app.stage);
            const canvas2 = document.createElement('canvas');

            canvas2.width = canvas.width;
            canvas2.height = canvas.height;
            document.body.appendChild(canvas);

            const context = canvas2.getContext('2d');

            context.drawImage(canvas, 0, 0);
            const imageData = context.getImageData(0, 0, outputOptions.width, outputOptions.height);

            await saveFrame(obj.frame, toBase64(imageData.data));
        }

        // Wait for next tick to render next filter
        await new Promise(requestAnimationFrame);
    }

    await screenshotsDone();
}

run().catch((err) =>
{
    // Surface to puppeteer via pageerror
    setTimeout(() =>
    {
        throw err;
    });
});
