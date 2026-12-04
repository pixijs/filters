export default function ()
{
    this.addFilter('BoxShadowFilter', {
        fishOnly: true,
        args: {
            offset: { x: 0, y: 8 },
            blur: 16,
            borderRadius: 12,
            color: 'rgba(0, 0, 0, 0.5)',
        },
        oncreate(folder)
        {
            const shadow = { color: 0x000000, alpha: 0.5, layered: false };
            const updateColor = () =>
            {
                this.color = new PIXI.Color(shadow.color).setAlpha(shadow.alpha);
            };
            // The controls above edit the first shadow; extra layers are fixed
            const updateLayers = () =>
            {
                const first = {
                    offset: { x: this.offsetX, y: this.offsetY },
                    blur: this.blur,
                    spread: this.spread,
                    inset: this.inset,
                    color: this.color,
                };

                this.shadows = shadow.layered
                    ? [
                        first,
                        { offset: { x: 0, y: 2 }, blur: 4, color: 'rgba(0, 0, 0, 0.3)' },
                        { offset: { x: 0, y: 2 }, blur: 4, inset: true, color: 'rgba(255, 255, 255, 0.5)' },
                    ]
                    : [first];
            };

            folder.add(this, 'offsetX', -50, 50).name('offset.x');
            folder.add(this, 'offsetY', -50, 50).name('offset.y');
            folder.add(this, 'blur', 0, 60);
            folder.add(this, 'spread', -30, 30);
            folder.add(this, 'borderRadius', 0, 60);
            folder.add(this, 'inset');
            folder.addColor(shadow, 'color').onChange(updateColor);
            folder.add(shadow, 'alpha', 0, 1).name('color alpha').onChange(updateColor);
            folder.add(shadow, 'layered').name('layered shadows').onChange(updateLayers);
            folder.add(this, 'shadowOnly');
            folder.add(this, 'clipContent');
        },
    });
}
