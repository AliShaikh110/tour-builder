"use client";

import { ExternalLink, Globe, RotateCcw, RotateCw } from "lucide-react";
import { useId, useState, type FocusEvent, type ReactNode } from "react";
import { CopyButton } from "@/components/copy-button";
import { SliderField } from "@/components/editor/panel-fields";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { useSpinStore } from "@/lib/spins/api";
import { spinEmbedCode, spinLink, type EmbedSize } from "@/lib/spins/share";
import { DEFAULT_SPIN_SETTINGS, shownFrames, type ControlsPosition, type Spin, type SpinSettings } from "@/lib/spins/types";
import { cn } from "@/lib/utils";

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="space-y-3 border-b px-4 py-4 last:border-b-0">
      <div>
        <h3 id={id} className="text-sm font-medium">
          {title}
        </h3>
        {hint && <p className="mt-0.5 text-xs text-pretty text-muted-foreground">{hint}</p>}
      </div>
      {children}
    </section>
  );
}

function SwitchRow({
  label,
  hint,
  checked,
  onChange,
  disabled,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-3">
      <Label htmlFor={id} className={cn("flex-col items-start gap-0.5", disabled && "opacity-50")}>
        <span className="text-sm font-normal">{label}</span>
        {hint && <span className="text-xs font-normal text-muted-foreground">{hint}</span>}
      </Label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </div>
  );
}

function Choice<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly (readonly [T, ReactNode])[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="space-y-1.5">
      <p className="text-sm">{label}</p>
      <ToggleGroup
        type="single"
        variant="outline"
        size="sm"
        value={value}
        onValueChange={(v) => v && onChange(v as T)}
        aria-label={label}
        className="w-full"
      >
        {options.map(([v, text]) => (
          <ToggleGroupItem key={v} value={v} className="flex-1 data-[state=on]:bg-primary/15 data-[state=on]:text-primary">
            {text}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}

function ColorField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <div className="flex items-center justify-between gap-3">
      <Label htmlFor={id} className="text-sm font-normal">
        {label}
      </Label>
      <div className="flex items-center gap-1.5">
        <input
          type="color"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-label={`${label}: pick a colour`}
          className="size-7 cursor-pointer rounded-md border bg-transparent p-0.5 [&::-webkit-color-swatch]:rounded [&::-webkit-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0"
        />
        <Input
          id={id}
          value={draft ?? value}
          onChange={(e) => {
            const next = e.target.value.trim();
            setDraft(next);
            if (/^#[0-9a-f]{6}$/i.test(next)) onChange(next.toLowerCase());
          }}
          onBlur={() => setDraft(null)}
          maxLength={7}
          spellCheck={false}
          className="h-7 w-20 px-2 font-mono text-xs md:text-xs"
        />
      </div>
    </div>
  );
}

function useSettings(spin: Spin) {
  const updateSettings = useSpinStore((s) => s.updateSettings);
  return (change: Partial<SpinSettings>) => updateSettings(spin.id, change);
}

export function MotionPanel({ spin }: { spin: Spin }) {
  const set = useSettings(spin);
  const s = spin.settings;
  const resumes = s.resumeAutoplayMs !== null;
  return (
    <div>
      <Section title="Auto-rotation" hint="Turns the product by itself until the visitor takes over.">
        <SwitchRow label="Turn automatically" checked={s.autoplay} onChange={(autoplay) => set({ autoplay })} />
        <SliderField
          label="Time for one turn"
          value={s.turnSeconds}
          min={2}
          max={30}
          step={0.5}
          suffix="s"
          onChange={(turnSeconds) => set({ turnSeconds })}
        />
        <Choice
          label="Direction"
          value={s.spinDirection}
          options={[
            [
              "right",
              <>
                <RotateCw aria-hidden="true" /> Clockwise
              </>,
            ],
            [
              "left",
              <>
                <RotateCcw aria-hidden="true" /> Anticlockwise
              </>,
            ],
          ]}
          onChange={(spinDirection) => set({ spinDirection })}
        />
        <SwitchRow
          label="Start again after the visitor stops"
          hint={resumes ? `After ${(s.resumeAutoplayMs! / 1000).toFixed(1)} s without touching it` : "Stays still once the visitor has turned it"}
          checked={resumes}
          disabled={!s.autoplay}
          onChange={(on) => set({ resumeAutoplayMs: on ? (DEFAULT_SPIN_SETTINGS.resumeAutoplayMs ?? 4000) : null })}
        />
        {resumes && s.autoplay && (
          <SliderField
            label="Wait before starting again"
            value={s.resumeAutoplayMs! / 1000}
            min={1}
            max={20}
            step={0.5}
            suffix="s"
            onChange={(seconds) => set({ resumeAutoplayMs: Math.round(seconds * 1000) })}
          />
        )}
      </Section>
      <Section title="Dragging" hint="How the product follows the visitor's finger or mouse.">
        <SliderField
          label="Sensitivity"
          value={s.dragSensitivity}
          min={0.25}
          max={4}
          step={0.05}
          suffix="×"
          onChange={(dragSensitivity) => set({ dragSensitivity })}
        />
        <SwitchRow label="Keep turning after a flick" hint="Slows down naturally, like a turntable" checked={s.inertia} onChange={(inertia) => set({ inertia })} />
      </Section>
      <Section title="Zoom">
        <SliderField label="Closest zoom" value={s.maxZoom} min={1} max={5} step={0.25} suffix="×" onChange={(maxZoom) => set({ maxZoom })} />
        {s.maxZoom <= 1 && <p className="text-xs text-muted-foreground">Zooming is off.</p>}
      </Section>
    </div>
  );
}

const POSITIONS: readonly (readonly [ControlsPosition, string])[] = [
  ["bottom", "Bottom"],
  ["bottom-right", "Bottom right"],
  ["top-right", "Top right"],
];

export function LookPanel({ spin }: { spin: Spin }) {
  const set = useSettings(spin);
  const s = spin.settings;
  const setControl = (key: keyof SpinSettings["controls"], on: boolean) => set({ controls: { ...s.controls, [key]: on } });
  const backdrop = spin.source?.backgroundColor;
  return (
    <div>
      <Section title="Colours">
        <ColorField label="Background" value={s.background} onChange={(background) => set({ background })} />
        {backdrop && backdrop !== s.background && (
          <Button variant="link" size="sm" className="-mt-2 h-auto px-0 text-xs" onClick={() => set({ background: backdrop })}>
            Match the photo backdrop ({backdrop})
          </Button>
        )}
        <ColorField label="Accent" value={s.accent} onChange={(accent) => set({ accent })} />
        <Choice
          label="Controls"
          value={s.theme}
          options={[
            ["light", "Light"],
            ["dark", "Dark"],
          ]}
          onChange={(theme) => set({ theme })}
        />
      </Section>
      <Section title="Controls" hint="Buttons shown over the product.">
        <SwitchRow label="Play and pause" checked={s.controls.autoplay} onChange={(on) => setControl("autoplay", on)} />
        <SwitchRow label="Zoom in and out" checked={s.controls.zoom} disabled={s.maxZoom <= 1} onChange={(on) => setControl("zoom", on)} />
        <SwitchRow label="Full screen" checked={s.controls.fullscreen} onChange={(on) => setControl("fullscreen", on)} />
        <SwitchRow label="“Drag to turn” hint" hint="Shown until the visitor first touches it" checked={s.controls.hint} onChange={(on) => setControl("hint", on)} />
        <Choice label="Position" value={s.controlsPosition} options={POSITIONS} onChange={(controlsPosition) => set({ controlsPosition })} />
      </Section>
    </div>
  );
}

function selectAll(event: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) {
  event.currentTarget.select();
}

export function SharePanel({ spin }: { spin: Spin }) {
  const [origin] = useState(() => window.location.origin);
  const [size, setSize] = useState<"responsive" | "fixed">("responsive");
  const [height, setHeight] = useState(480);
  const publishId = useId();
  const update = useSpinStore((s) => s.update);
  const published = spin.status === "published";
  const canPublish = shownFrames(spin).length > 0;
  const link = spinLink(origin, spin.id);
  const embedSize: EmbedSize = size === "fixed" ? { kind: "fixed", height } : { kind: "responsive" };
  const code = spinEmbedCode(origin, spin, embedSize);

  return (
    <div>
      <Section title="Visibility">
        <div className="flex gap-3 rounded-lg bg-primary/8 p-3 ring-1 ring-primary/20">
          <Globe className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
          <div className="min-w-0 flex-1 text-xs">
            <Label htmlFor={publishId} className="text-sm font-medium">
              Published
            </Label>
            <p className="mt-1 text-pretty text-muted-foreground">
              {published
                ? "Anyone with the link or the embed can see this product spin."
                : "Draft: only you can open the link, and embeds show nothing. Publish when it's ready."}
            </p>
          </div>
          <Switch
            id={publishId}
            checked={published}
            disabled={!canPublish && !published}
            onCheckedChange={(checked) => update(spin.id, { status: checked ? "published" : "draft" })}
          />
        </div>
      </Section>

      <Section title="Link" hint="A page with just this product spin.">
        <div className="flex gap-2">
          <Input readOnly value={link} onFocus={selectAll} aria-label="Product spin link" className="font-mono text-xs md:text-xs" />
          <CopyButton text={link} label="link" compact />
        </div>
        <Button asChild variant="secondary" size="sm">
          <a href={link} target="_blank" rel="noreferrer">
            <ExternalLink aria-hidden="true" />
            Open in a new tab
          </a>
        </Button>
      </Section>

      <Section title="Embed" hint="Paste into your website, shop product page or blog.">
        <Choice
          label="Size"
          value={size}
          options={[
            ["responsive", "Fits the width"],
            ["fixed", "Fixed height"],
          ]}
          onChange={setSize}
        />
        {size === "fixed" && (
          <SliderField label="Height" value={height} min={240} max={900} step={10} suffix="px" onChange={(h) => setHeight(Math.round(h))} />
        )}
        <Textarea readOnly value={code} onFocus={selectAll} rows={5} aria-label="Embed code" className="resize-none font-mono text-[11px] leading-relaxed md:text-[11px]" />
        <CopyButton text={code} label="embed code" className="w-full" />
        {!published && <p className="text-xs text-warning">Publish the spin first, or the embed will say it isn&apos;t available.</p>}
      </Section>
    </div>
  );
}
