import {
    ColorSource,
    Container,
    Filter,
    FilterSystem,
    GlProgram,
    GpuProgram,
    Matrix,
    ObservablePoint,
    PointData,
    RendererType,
    RenderSurface,
    Texture,
    UniformGroup,
    WebGPURenderer,
} from 'pixi.js';
import { vertex, wgslVertex } from '../defaults';
import fragment from './box-shadow.frag';
import source from './box-shadow.wgsl';
import { BoxShadow, BoxShadowOptions } from './BoxShadow';

/** Corner radii in the order top-left, top-right, bottom-right, bottom-left. */
export type BoxShadowCornerRadii = [number, number, number, number];

/** Options for the BoxShadowFilter constructor. */
export interface BoxShadowFilterOptions extends BoxShadowOptions
{
    /**
     * Up to {@link BoxShadowFilter.MAX_SHADOWS} shadows, like a CSS `box-shadow` list: the first
     * is on top, and outer and inset shadows can be mixed. When given, the single-shadow
     * options (`offset`, `blur`, `spread`, `inset`, `color`) are ignored.
     */
    shadows?: BoxShadowOptions[];
    /**
     * Corner radius of the box: one number for every corner, or
     * `[topLeft, topRight, bottomRight, bottomLeft]`.
     * @default 0
     */
    borderRadius?: number | BoxShadowCornerRadii;
    /**
     * Hide the content, only show the shadows.
     * @default false
     */
    shadowOnly?: boolean;
    /**
     * Clip the content to the rounded box, like CSS clips an element's background to its
     * `border-radius`. Also anti-aliases the box's edges.
     * @default true
     */
    clipContent?: boolean;
    /**
     * The resolution of the filter.
     * @default 1
     */
    resolution?: number;
}

/** The parts of FilterSystem's private active filter data that BoxShadowFilter reads. */
interface ActiveFilterData
{
    container?: Container | null;
    bounds?: { minX: number; minY: number };
}

/**
 * A CSS `box-shadow`-style shadow for optionally rounded rectangles, rendered in a single
 * pass with an analytic Gaussian blur. Supports up to 4 outer and inset shadows at once.<br>
 * ![original](../screenshots/original.png)![filter](../screenshots/box-shadow.png)
 *
 * Unlike {@link DropShadowFilter}, the shadow ignores the content's alpha: it is always a
 * rounded rectangle the size of the display object's bounds. Outer shadows show through
 * transparent pixels of the content, and inset shadows are drawn over the content.
 * By default the content is clipped to the rounded box (`clipContent`).
 *
 * The box is the display object's local bounds, and every length (offset, blur, spread,
 * radius) is in its local space, like CSS on a transformed element: the shadow rotates,
 * scales and skews with the object.
 *
 * Notes:
 * - Padding grows with the largest world scale the filter has seen. PixiJS reads padding
 *   before the filter runs, so when an object first scales up, its blur tail can be cut off
 *   for one frame.
 * - The transform comes from PixiJS's internal filter state. If that's unavailable, the
 *   shadow falls back to the axis-aligned filter area, which should be first in a padded
 *   filter chain.
 * @class
 * @extends Filter
 * @example
 * // One shadow
 * sprite.filters = [new BoxShadowFilter({ offset: { x: 0, y: 8 }, blur: 16, borderRadius: 12 })];
 *
 * // Several shadows, first on top
 * sprite.filters = [new BoxShadowFilter({
 *     borderRadius: 12,
 *     shadows: [
 *         { offset: { x: 0, y: 8 }, blur: 16, color: 'rgba(0, 0, 0, 0.4)' },
 *         { offset: { x: 0, y: 1 }, blur: 2, color: 'rgba(0, 0, 0, 0.2)' },
 *         { offset: { x: 0, y: 1 }, blur: 0, inset: true, color: 'rgba(255, 255, 255, 0.3)' },
 *     ],
 * })];
 */
export class BoxShadowFilter extends Filter
{
    /** The most shadows one filter can draw. */
    public static readonly MAX_SHADOWS = 4;

    /** Default values for options. */
    public static readonly DEFAULT_OPTIONS: BoxShadowFilterOptions = {
        ...BoxShadow.DEFAULT_OPTIONS,
        borderRadius: 0,
        shadowOnly: false,
        clipContent: true,
        resolution: 1,
    };

    /** Uniforms that can differ for each object the filter draws. */
    public uniforms: {
        uRadius: Float32Array;
        uBox: Float32Array;
        uTransform: Matrix;
        uPixelSize: number;
        uClip: number;
        uShadowOnly: number;
    };

    /** Uniforms for the shadow list, shared by every object the filter draws. */
    public layerUniforms: {
        /** Premultiplied color of each shadow */
        uLayerColor: Float32Array;
        /** offset.x, offset.y, σ (blur / 2) and spread of each shadow */
        uLayerParams: Float32Array;
        /** 1 for each inset shadow */
        uLayerInset: Float32Array;
        uLayerCount: number;
    };

    private _shadows: BoxShadow[] = [];
    /** Stand-in for the shorthand properties when there are no shadows; becomes shadows[0] once changed */
    private _detached!: BoxShadow;
    private _borderRadius: number | BoxShadowCornerRadii = 0;
    /** Largest world scale seen in apply(), used to size padding in screen pixels */
    private _maxScale = 1;
    private _worldTransform = new Matrix();
    private _uniformGroup: UniformGroup;

    /**
     * @param options - Options for the BoxShadowFilter constructor.
     */
    constructor(options?: BoxShadowFilterOptions)
    {
        const opts = { ...BoxShadowFilter.DEFAULT_OPTIONS, ...options } as Required<BoxShadowFilterOptions>;
        const max = BoxShadowFilter.MAX_SHADOWS;

        const gpuProgram = GpuProgram.from({
            vertex: {
                source: wgslVertex,
                entryPoint: 'mainVertex',
            },
            fragment: {
                source,
                entryPoint: 'mainFragment',
            },
        });

        const glProgram = GlProgram.from({
            vertex,
            fragment,
            name: 'box-shadow-filter',
        });

        super({
            gpuProgram,
            glProgram,
            resources: {
                // Per draw, batched on WebGPU, so it must stay within 128 bytes
                boxShadowUniforms: {
                    uRadius: { value: new Float32Array(4), type: 'vec4<f32>' },
                    uBox: { value: new Float32Array(4), type: 'vec4<f32>' },
                    uTransform: { value: new Matrix(), type: 'mat3x3<f32>' },
                    uPixelSize: { value: 1, type: 'f32' },
                    uClip: { value: 1, type: 'f32' },
                    uShadowOnly: { value: 0, type: 'f32' },
                },
                boxShadowLayers: {
                    uLayerColor: { value: new Float32Array(4 * max), type: 'vec4<f32>', size: max },
                    uLayerParams: { value: new Float32Array(4 * max), type: 'vec4<f32>', size: max },
                    uLayerInset: { value: new Float32Array(4), type: 'vec4<f32>' },
                    uLayerCount: { value: 0, type: 'f32' },
                },
            },
            resolution: opts.resolution,
            clipToViewport: false,
        });

        this._uniformGroup = this.resources.boxShadowUniforms as UniformGroup;
        this.uniforms = this._uniformGroup.uniforms as BoxShadowFilter['uniforms'];
        this.layerUniforms = (this.resources.boxShadowLayers as UniformGroup).uniforms as BoxShadowFilter['layerUniforms'];

        this.shadows = options?.shadows ?? [{
            offset: opts.offset,
            blur: opts.blur,
            spread: opts.spread,
            inset: opts.inset,
            color: opts.color,
        }];
        this.borderRadius = opts.borderRadius;
        this.shadowOnly = opts.shadowOnly;
        this.clipContent = opts.clipContent;
    }

    /**
     * The shadows, first on top. Change a shadow's properties directly
     * (`filter.shadows[1].blur = 4`); assign a new array to add or remove shadows.
     */
    get shadows(): readonly BoxShadow[] { return this._shadows; }
    set shadows(value: readonly (BoxShadowOptions | BoxShadow)[])
    {
        if (value.length > BoxShadowFilter.MAX_SHADOWS)
        {
            throw new Error(`BoxShadowFilter supports up to ${BoxShadowFilter.MAX_SHADOWS} shadows, got ${value.length}`);
        }

        const sync = () => this._syncShadows();

        this._shadows = value.map((shadow) => new BoxShadow(BoxShadowFilter._toOptions(shadow), sync));
        this._detached = new BoxShadow(undefined, (shadow) =>
        {
            if (!this._shadows.length) this._shadows = [shadow];
            if (this._shadows[0] === shadow) this._syncShadows();
        });
        this._syncShadows();
    }

    /**
     * Shorthand for `shadows[0].offset`.
     * @default {x:0,y:4}
     */
    get offset(): ObservablePoint { return this._first.offset; }
    set offset(value: PointData) { this._first.offset.set(value.x, value.y); }

    /**
     * Shorthand for `shadows[0].offset.x`.
     * @default 0
     */
    get offsetX(): number { return this._first.offset.x; }
    set offsetX(value: number) { this._first.offset.x = value; }

    /**
     * Shorthand for `shadows[0].offset.y`.
     * @default 4
     */
    get offsetY(): number { return this._first.offset.y; }
    set offsetY(value: number) { this._first.offset.y = value; }

    /**
     * Shorthand for `shadows[0].blur`: CSS-style blur radius in pixels.
     * @default 8
     */
    get blur(): number { return this._first.blur; }
    set blur(value: number) { this._first.blur = value; }

    /**
     * Shorthand for `shadows[0].spread`.
     * @default 0
     */
    get spread(): number { return this._first.spread; }
    set spread(value: number) { this._first.spread = value; }

    /**
     * Shorthand for `shadows[0].inset`.
     * @default false
     */
    get inset(): boolean { return this._first.inset; }
    set inset(value: boolean) { this._first.inset = value; }

    /**
     * Shorthand for `shadows[0].color`, including its alpha.
     * @default 'rgba(0, 0, 0, 0.5)'
     */
    get color(): ColorSource { return this._first.color; }
    set color(value: ColorSource) { this._first.color = value; }

    /**
     * Corner radius of the box: one number for every corner, or
     * `[topLeft, topRight, bottomRight, bottomLeft]`. Negative values are treated as 0.
     * @default 0
     */
    get borderRadius(): number | BoxShadowCornerRadii { return this._borderRadius; }
    set borderRadius(value: number | BoxShadowCornerRadii)
    {
        this._borderRadius = value;

        const radius = this.uniforms.uRadius;

        for (let i = 0; i < 4; i++)
        {
            radius[i] = Math.max(0, typeof value === 'number' ? value : value[i]);
        }
    }

    /**
     * Hide the content, only show the shadows.
     * @default false
     */
    get shadowOnly(): boolean { return this.uniforms.uShadowOnly === 1; }
    set shadowOnly(value: boolean) { this.uniforms.uShadowOnly = value ? 1 : 0; }

    /**
     * Clip the content to the rounded box, like CSS clips an element's background to its
     * `border-radius`. Also anti-aliases the box's edges.
     * @default true
     */
    get clipContent(): boolean { return this.uniforms.uClip === 1; }
    set clipContent(value: boolean) { this.uniforms.uClip = value ? 1 : 0; }

    /**
     * Override existing apply method in `Filter`
     * @override
     * @ignore
     */
    public override apply(
        filterManager: FilterSystem,
        input: Texture,
        output: RenderSurface,
        clearMode: boolean,
    ): void
    {
        const data = (filterManager as unknown as { _activeFilterData?: ActiveFilterData })._activeFilterData;
        const container = data?.container;
        const uniforms = this.uniforms;
        const box = uniforms.uBox;
        // Maps texture coordinates to frame pixels
        const transform = uniforms.uTransform.set(input.source.width, 0, 0, input.source.height, 0, 0);

        if (container && data.bounds)
        {
            // Same mapping as FilterSystem.calculateSpriteMatrix: texture → global → local
            const world = container.worldTransform.copyTo(this._worldTransform);
            const renderGroup = container.renderGroup || container.parentRenderGroup;

            if (renderGroup?.cacheToLocalTransform)
            {
                world.prepend(renderGroup.cacheToLocalTransform);
            }

            const { a, b, c, d } = world;
            const det = Math.abs((a * d) - (b * c));
            // Largest singular value of the linear part
            const sumSq = (a * a) + (b * b) + (c * c) + (d * d);
            const scale = Math.sqrt((sumSq + Math.sqrt(Math.max(0, (sumSq * sumSq) - (4 * det * det)))) / 2);

            transform.tx = data.bounds.minX;
            transform.ty = data.bounds.minY;
            transform.prepend(world.invert());

            const bounds = container.getLocalBounds();

            box[0] = bounds.minX;
            box[1] = bounds.minY;
            box[2] = bounds.maxX;
            box[3] = bounds.maxY;
            uniforms.uPixelSize = det > 0 ? 1 / Math.sqrt(det) : 1;

            if (scale > this._maxScale)
            {
                this._maxScale = scale;
                this._updatePadding();
            }
        }
        else
        {
            // Axis-aligned fallback: the frame shrunk by this filter's padding
            const padding = this.padding;

            box[0] = padding;
            box[1] = padding;
            box[2] = input.frame.width - padding;
            box[3] = input.frame.height - padding;
            uniforms.uPixelSize = 1;
        }

        // On WebGPU, a filter shared by several containers would otherwise draw them all with
        // the last container's uniforms, so give each draw its own slice of the uniform batch
        // (the same approach as PixiJS's BlurFilterPass)
        const renderer = filterManager.renderer;

        if (renderer?.type === RendererType.WEBGPU)
        {
            const uniformBatch = (renderer as WebGPURenderer).renderPipes.uniformBatch;

            this.groups[1].setResource(uniformBatch.getUboResource(this._uniformGroup), 0);
        }

        filterManager.applyFilter(this, input, output, clearMode);
    }

    /** The shadow the shorthand properties use */
    private get _first(): BoxShadow
    {
        return this._shadows[0] ?? this._detached;
    }

    private static _toOptions(shadow: BoxShadowOptions | BoxShadow): BoxShadowOptions
    {
        const { offset, blur, spread, inset, color } = shadow;

        return { offset: offset && { x: offset.x, y: offset.y }, blur, spread, inset, color };
    }

    /** Copy every shadow into the layer uniforms and resize the padding */
    private _syncShadows(): void
    {
        const { uLayerColor, uLayerParams, uLayerInset } = this.layerUniforms;
        const shadows = this._shadows;

        for (let i = 0; i < shadows.length; i++)
        {
            const shadow = shadows[i];

            uLayerColor.set(shadow.premultiplied, i * 4);
            uLayerParams[i * 4] = shadow.offset.x;
            uLayerParams[(i * 4) + 1] = shadow.offset.y;
            uLayerParams[(i * 4) + 2] = shadow.blur / 2;
            uLayerParams[(i * 4) + 3] = shadow.spread;
            uLayerInset[i] = shadow.inset ? 1 : 0;
        }

        this.layerUniforms.uLayerCount = shadows.length;
        this._updatePadding();
    }

    /**
     * Grow the filter area enough to hold every outer shadow, scaled from local to screen
     * pixels. An integer because PixiJS truncates padding, and the fallback box needs the
     * exact value.
     */
    private _updatePadding(): void
    {
        let padding = 0;

        for (const shadow of this._shadows)
        {
            padding = Math.max(padding, shadow.padding);
        }

        this.padding = Math.ceil(padding * this._maxScale);
    }
}
