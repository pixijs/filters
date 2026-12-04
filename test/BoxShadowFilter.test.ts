import { Matrix } from 'pixi.js';
import { BoxShadowFilter } from '../src/box-shadow';
import { describe, expect, jest, test } from '@jest/globals';

const near = (actual: ArrayLike<number>, expected: number[]) =>
{
    expect(Array.from(actual).length).toBe(expected.length);
    expected.forEach((value, i) => expect(actual[i]).toBeCloseTo(value, 5));
};

/** The uniforms of shadow `i` */
const layer = (filter: BoxShadowFilter, i = 0) =>
{
    const { uLayerColor, uLayerParams, uLayerInset } = filter.layerUniforms;

    return {
        color: uLayerColor.subarray(i * 4, (i * 4) + 4),
        offset: uLayerParams.subarray(i * 4, (i * 4) + 2),
        sigma: uLayerParams[(i * 4) + 2],
        spread: uLayerParams[(i * 4) + 3],
        inset: uLayerInset[i],
    };
};

describe('BoxShadowFilter', () =>
{
    test('applies defaults', () =>
    {
        const filter = new BoxShadowFilter();
        const { uniforms } = filter;

        expect(filter.shadows.length).toBe(1);
        expect(filter.offsetX).toBe(0);
        expect(filter.offsetY).toBe(4);
        expect(filter.blur).toBe(8);
        expect(filter.spread).toBe(0);
        expect(filter.borderRadius).toBe(0);
        expect(filter.inset).toBe(false);
        expect(filter.shadowOnly).toBe(false);
        expect(filter.clipToViewport).toBe(false);
        near(layer(filter).color, [0, 0, 0, 0.5]);
        near(layer(filter).offset, [0, 4]);
        expect(layer(filter).sigma).toBe(4);
        expect(layer(filter).spread).toBe(0);
        expect(layer(filter).inset).toBe(0);
        expect(filter.layerUniforms.uLayerCount).toBe(1);
        near(uniforms.uRadius, [0, 0, 0, 0]);
        expect(uniforms.uShadowOnly).toBe(0);
        expect(filter.clipContent).toBe(true);
        expect(uniforms.uClip).toBe(1);
        // ceil(4 + 0 + 1.5 * 8)
        expect(filter.padding).toBe(16);
    });

    test('constructor options override defaults', () =>
    {
        const filter = new BoxShadowFilter({
            offset: { x: -10, y: 3 },
            blur: 20,
            spread: 5,
            borderRadius: [1, 2, 3, 4],
            inset: true,
            color: 0xff0000,
            shadowOnly: true,
        });

        near(layer(filter).offset, [-10, 3]);
        expect(layer(filter).sigma).toBe(10);
        expect(layer(filter).spread).toBe(5);
        expect(layer(filter).inset).toBe(1);
        near(layer(filter).color, [1, 0, 0, 1]);
        near(filter.uniforms.uRadius, [1, 2, 3, 4]);
        expect(filter.uniforms.uShadowOnly).toBe(1);
        expect(filter.padding).toBe(0);
    });

    test('color carries alpha and is premultiplied', () =>
    {
        const filter = new BoxShadowFilter();
        const uLayerColor = filter.layerUniforms.uLayerColor;

        filter.color = 'rgba(255, 0, 0, 0.5)';
        near(layer(filter).color, [0.5, 0, 0, 0.5]);
        expect(filter.color).toBe('rgba(255, 0, 0, 0.5)');

        filter.color = '#00ff0080';
        near(layer(filter).color, [0, 128 / 255, 0, 128 / 255]);

        filter.color = 0x0000ff;
        near(layer(filter).color, [0, 0, 1, 1]);

        expect(filter.layerUniforms.uLayerColor).toBe(uLayerColor);
    });

    test('borderRadius accepts a number or four corners', () =>
    {
        const filter = new BoxShadowFilter();
        const uRadius = filter.uniforms.uRadius;

        filter.borderRadius = 12;
        near(filter.uniforms.uRadius, [12, 12, 12, 12]);
        expect(filter.borderRadius).toBe(12);

        filter.borderRadius = [0, 12, 24, 48];
        near(filter.uniforms.uRadius, [0, 12, 24, 48]);
        expect(filter.borderRadius).toEqual([0, 12, 24, 48]);

        filter.borderRadius = -5;
        near(filter.uniforms.uRadius, [0, 0, 0, 0]);

        expect(filter.uniforms.uRadius).toBe(uRadius);
    });

    test('offset updates uniforms and padding however it is set', () =>
    {
        const filter = new BoxShadowFilter({ blur: 0 });

        filter.offset = { x: 7, y: -2 };
        near(layer(filter).offset, [7, -2]);
        // ceil(hypot(7, -2))
        expect(filter.padding).toBe(8);

        filter.offsetY = -20;
        near(layer(filter).offset, [7, -20]);
        expect(filter.padding).toBe(22);

        filter.offset.x = 30;
        near(layer(filter).offset, [30, -20]);
        expect(filter.offsetX).toBe(30);
        expect(filter.padding).toBe(37);
    });

    test('padding covers offset, spread and the blur tail', () =>
    {
        const filter = new BoxShadowFilter({ offset: { x: 0, y: 0 }, blur: 0 });

        expect(filter.padding).toBe(0);

        filter.spread = 5;
        expect(filter.padding).toBe(5);

        filter.spread = -5;
        expect(filter.padding).toBe(0);

        filter.blur = 5;
        // ceil(1.5 * 5)
        expect(filter.padding).toBe(8);
        expect(layer(filter).sigma).toBe(2.5);

        filter.blur = -1;
        expect(filter.blur).toBe(0);
        expect(filter.padding).toBe(0);

        filter.blur = 10;
        filter.inset = true;
        expect(filter.padding).toBe(0);

        filter.inset = false;
        expect(filter.padding).toBe(15);
    });

    test('clipContent toggles the uniform', () =>
    {
        const filter = new BoxShadowFilter({ clipContent: false });

        expect(filter.uniforms.uClip).toBe(0);
        filter.clipContent = true;
        expect(filter.uniforms.uClip).toBe(1);
        expect(filter.clipContent).toBe(true);
    });

    test('shadowOnly toggles the uniform', () =>
    {
        const filter = new BoxShadowFilter();

        filter.shadowOnly = true;
        expect(filter.uniforms.uShadowOnly).toBe(1);
        filter.shadowOnly = false;
        expect(filter.uniforms.uShadowOnly).toBe(0);
    });

    describe('multiple shadows', () =>
    {
        test('fills one layer per shadow, in order, with defaults for missing fields', () =>
        {
            const filter = new BoxShadowFilter({
                offset: { x: 99, y: 99 },
                shadows: [
                    { offset: { x: 0, y: 8 }, blur: 16, color: 'rgba(0, 0, 0, 0.4)' },
                    { offset: { x: 0, y: 1 }, blur: 2 },
                    { inset: true, blur: 6, spread: 2, color: 0xffffff },
                ],
            });

            expect(filter.shadows.length).toBe(3);
            expect(filter.layerUniforms.uLayerCount).toBe(3);
            near(layer(filter, 0).offset, [0, 8]);
            near(layer(filter, 0).color, [0, 0, 0, 0.4]);
            near(layer(filter, 1).offset, [0, 1]);
            expect(layer(filter, 1).sigma).toBe(1);
            near(layer(filter, 1).color, [0, 0, 0, 0.5]);
            near(layer(filter, 2).offset, [0, 4]);
            expect(layer(filter, 2).inset).toBe(1);
            expect(layer(filter, 2).spread).toBe(2);
            near(layer(filter, 2).color, [1, 1, 1, 1]);
            // The flat options are ignored when shadows are given
            expect(filter.offsetX).toBe(0);
            // max(ceil(8 + 24), ceil(1 + 3)); inset adds none
            expect(filter.padding).toBe(32);
        });

        test('changing a shadow updates its layer and the padding', () =>
        {
            const filter = new BoxShadowFilter({ shadows: [{ blur: 0, offset: { x: 0, y: 0 } }, { blur: 0 }] });

            expect(filter.padding).toBe(4);

            filter.shadows[1].blur = 20;
            expect(layer(filter, 1).sigma).toBe(10);
            expect(filter.padding).toBe(34);

            filter.shadows[1].offset.y = 0;
            near(layer(filter, 1).offset, [0, 0]);
            expect(filter.padding).toBe(30);

            filter.shadows[1].inset = true;
            expect(layer(filter, 1).inset).toBe(1);
            expect(filter.padding).toBe(0);

            filter.shadows[0].color = 'red';
            near(layer(filter, 0).color, [1, 0, 0, 1]);

            // The shorthand edits shadows[0]
            filter.blur = 4;
            expect(filter.shadows[0].blur).toBe(4);
            expect(layer(filter, 0).sigma).toBe(2);
        });

        test('assigning shadows replaces them, up to MAX_SHADOWS', () =>
        {
            const filter = new BoxShadowFilter();
            const first = filter.shadows[0];

            filter.shadows = [{ blur: 1 }, { blur: 2 }, { blur: 3 }, { blur: 4 }];
            expect(filter.layerUniforms.uLayerCount).toBe(4);
            expect(layer(filter, 3).sigma).toBe(2);

            // Assigning copies the entries, so the old BoxShadow no longer drives a layer
            first.blur = 50;
            expect(filter.shadows[0].blur).toBe(1);

            expect(() =>
            {
                filter.shadows = [{}, {}, {}, {}, {}];
            }).toThrow('up to 4 shadows');
            expect(filter.layerUniforms.uLayerCount).toBe(4);

            // Existing BoxShadow objects can be reused
            filter.shadows = [filter.shadows[3]];
            expect(filter.shadows[0].blur).toBe(4);
        });

        test('no shadows draws none, and the shorthand adds one when changed', () =>
        {
            const filter = new BoxShadowFilter({ shadows: [] });

            expect(filter.layerUniforms.uLayerCount).toBe(0);
            expect(filter.padding).toBe(0);

            // Reading the shorthand doesn't add a shadow
            expect(filter.blur).toBe(8);
            expect(filter.shadows.length).toBe(0);

            filter.offset.y = 10;
            expect(filter.shadows.length).toBe(1);
            expect(filter.layerUniforms.uLayerCount).toBe(1);
            near(layer(filter).offset, [0, 10]);
        });
    });

    describe('apply', () =>
    {
        const size = { width: 200, height: 100 };

        /** Fake the parts of FilterSystem and the filtered container that apply() reads */
        const setup = (filter: BoxShadowFilter, worldTransform: Matrix) =>
        {
            const container = {
                worldTransform,
                renderGroup: null as null,
                parentRenderGroup: null as null,
                getLocalBounds: () => ({ minX: 0, minY: 0, maxX: size.width, maxY: size.height }),
            };
            // Global AABB of the local box, padded like FilterSystem does
            const corners = [[0, 0], [size.width, 0], [0, size.height], [size.width, size.height]]
                .map(([x, y]) => worldTransform.apply({ x, y }));
            const pad = filter.padding;
            const minX = Math.min(...corners.map((p) => p.x)) - pad;
            const minY = Math.min(...corners.map((p) => p.y)) - pad;
            const maxX = Math.max(...corners.map((p) => p.x)) + pad;
            const maxY = Math.max(...corners.map((p) => p.y)) + pad;
            const input = {
                source: { width: maxX - minX, height: maxY - minY },
                frame: { width: maxX - minX, height: maxY - minY },
            };
            const filterManager = {
                _activeFilterData: { container, bounds: { minX, minY, maxX, maxY } },
                applyFilter: jest.fn(),
            };
            const output = {};

            filter.apply(filterManager as any, input as any, output as any, true);

            // Texture coordinate of a local point
            const toUv = (x: number, y: number) =>
            {
                const p = worldTransform.apply({ x, y });

                return { x: (p.x - minX) / input.source.width, y: (p.y - minY) / input.source.height };
            };

            return { filterManager, input, output, toUv };
        };

        test('maps texture coordinates to local space in one pass', () =>
        {
            const filter = new BoxShadowFilter();
            const { filterManager, input, output, toUv } = setup(filter, new Matrix().translate(100, 100));
            const local = filter.uniforms.uTransform.apply(toUv(10, 20));

            expect(local.x).toBeCloseTo(10, 4);
            expect(local.y).toBeCloseTo(20, 4);
            near(filter.uniforms.uBox, [0, 0, 200, 100]);
            expect(filter.uniforms.uPixelSize).toBeCloseTo(1, 5);
            expect(filterManager.applyFilter).toHaveBeenCalledTimes(1);
            expect(filterManager.applyFilter).toHaveBeenCalledWith(filter, input, output, true);
        });

        test('follows rotation and scale, and grows padding for the scale', () =>
        {
            const filter = new BoxShadowFilter();
            const transform = new Matrix().scale(2, 2).rotate(Math.PI / 3).translate(300, 100);

            expect(filter.padding).toBe(16);

            const { toUv } = setup(filter, transform);
            const local = filter.uniforms.uTransform.apply(toUv(150, 75));

            expect(local.x).toBeCloseTo(150, 3);
            expect(local.y).toBeCloseTo(75, 3);
            near(filter.uniforms.uBox, [0, 0, 200, 100]);
            expect(filter.uniforms.uPixelSize).toBeCloseTo(0.5, 5);
            // ceil(16 * 2), applied from the next frame
            expect(filter.padding).toBe(32);

            // Scale is a high-water mark, so later changes keep it
            filter.blur = 0;
            expect(filter.padding).toBe(8);
        });

        test('falls back to the axis-aligned frame without filter data', () =>
        {
            const filter = new BoxShadowFilter();
            const pad = filter.padding;
            const input = { source: { width: 232, height: 132 }, frame: { width: 232, height: 132 } };
            const filterManager = { applyFilter: jest.fn() };

            filter.apply(filterManager as any, input as any, {} as any, false);

            const local = filter.uniforms.uTransform.apply({ x: 0.5, y: 0.25 });

            expect(local.x).toBeCloseTo(116, 4);
            expect(local.y).toBeCloseTo(33, 4);
            near(filter.uniforms.uBox, [pad, pad, 232 - pad, 132 - pad]);
            expect(filter.uniforms.uPixelSize).toBe(1);
            expect(filterManager.applyFilter).toHaveBeenCalledTimes(1);
        });
    });
});
