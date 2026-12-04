import { Color, ColorSource, ObservablePoint, PointData } from 'pixi.js';

/** One shadow of a {@link BoxShadowFilter}, like one entry of a CSS `box-shadow` list. */
export interface BoxShadowOptions
{
    /**
     * The offset of the shadow from the box.
     * @default {x:0,y:4}
     */
    offset?: PointData;
    /**
     * CSS-style blur radius in pixels. The Gaussian standard deviation is half of this.
     * @default 8
     */
    blur?: number;
    /**
     * Grows (positive) or shrinks (negative) the shadow box on every side.
     * @default 0
     */
    spread?: number;
    /**
     * Draw the shadow inside the box, over the content, instead of behind it.
     * @default false
     */
    inset?: boolean;
    /**
     * The shadow color, including its alpha, e.g. `'rgba(0, 0, 0, 0.5)'` or `'#00000080'`.
     * A color without alpha (e.g. `0x000000`) is fully opaque.
     * @default 'rgba(0, 0, 0, 0.5)'
     */
    color?: ColorSource;
}

/**
 * A live shadow of a {@link BoxShadowFilter}: changing a property updates the filter.
 * Get these from `filter.shadows`; to add or remove shadows, assign a new array.
 */
export class BoxShadow
{
    /** Default values for options. */
    public static readonly DEFAULT_OPTIONS: Required<BoxShadowOptions> = {
        offset: { x: 0, y: 4 },
        blur: 8,
        spread: 0,
        inset: false,
        color: 'rgba(0, 0, 0, 0.5)',
    };

    /** The offset of the shadow from the box. Setting `offset.x` or `offset.y` directly also works. */
    public readonly offset: ObservablePoint;

    /** Premultiplied color, kept up to date for the shader. */
    public readonly premultiplied = new Float32Array(4);

    private _blur = 0;
    private _spread = 0;
    private _inset = false;
    private _colorValue: ColorSource = 0;
    private readonly _color = new Color();
    private readonly _onUpdate: (shadow: BoxShadow) => void;
    private _ready = false;

    /**
     * @param options - The shadow's options. Missing fields use {@link BoxShadow.DEFAULT_OPTIONS}.
     * @param onUpdate - Called after any property changes.
     */
    constructor(options: BoxShadowOptions | undefined, onUpdate: (shadow: BoxShadow) => void)
    {
        const opts = { ...BoxShadow.DEFAULT_OPTIONS };

        // Copy only the fields that are set, so `undefined` keeps the default
        for (const key in options)
        {
            const value = options[key as keyof BoxShadowOptions];

            if (value !== undefined) (opts as Record<string, unknown>)[key] = value;
        }

        this._onUpdate = onUpdate;
        this.offset = new ObservablePoint({ _onUpdate: () => this._changed() }, opts.offset.x, opts.offset.y);
        this.blur = opts.blur;
        this.spread = opts.spread;
        this.inset = opts.inset;
        this.color = opts.color;
        this._ready = true;
    }

    /**
     * CSS-style blur radius in pixels. Negative values are treated as 0.
     * @default 8
     */
    get blur(): number { return this._blur; }
    set blur(value: number)
    {
        this._blur = Math.max(0, value);
        this._changed();
    }

    /**
     * Grows (positive) or shrinks (negative) the shadow box on every side.
     * @default 0
     */
    get spread(): number { return this._spread; }
    set spread(value: number)
    {
        this._spread = value;
        this._changed();
    }

    /**
     * Draw the shadow inside the box, over the content, instead of behind it.
     * @default false
     */
    get inset(): boolean { return this._inset; }
    set inset(value: boolean)
    {
        this._inset = value;
        this._changed();
    }

    /**
     * The shadow color, including its alpha.
     * @default 'rgba(0, 0, 0, 0.5)'
     */
    get color(): ColorSource { return this._colorValue; }
    set color(value: ColorSource)
    {
        this._colorValue = value;
        this._color.setValue(value);

        const out = this.premultiplied;
        const alpha = this._color.alpha;

        this._color.toArray(out);
        out[0] *= alpha;
        out[1] *= alpha;
        out[2] *= alpha;
        this._changed();
    }

    /**
     * Padding, in local pixels, that the outer shadow needs: its offset in any direction (it
     * rotates with the object), positive spread and the Gaussian tail out to 3σ (1.5 × blur).
     * Inset shadows need none.
     */
    get padding(): number
    {
        if (this._inset) return 0;

        return Math.hypot(this.offset.x, this.offset.y) + Math.max(0, this._spread) + (this._blur * 1.5);
    }

    private _changed(): void
    {
        if (this._ready) this._onUpdate(this);
    }
}
