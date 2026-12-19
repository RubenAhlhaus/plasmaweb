import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { ToolpathCanvas } from '@/components/plasma/ToolpathCanvas';
import { buildTimeline } from '@/features/nest/preview/timeline';
import { useAppStore } from '@/store';
import type { PlasmaToolpath } from '@/store/types';

/** Used when the machine's rapid velocity is unknown; the estimate is then labelled approximate. */
const FALLBACK_RAPID_MM_PER_S = 100;
/** Used only when neither the cut feed pin nor the material has a cut speed. */
const FALLBACK_CUT_MM_PER_MIN = 1000;

export type NestPreviewProps = {
  /** LinuxCNC's interpreted toolpath of the program that would be sent. */
  toolpath: PlasmaToolpath | null;
  verifying: boolean;
  /** The program passed LinuxCNC's check against the current layout. */
  verified?: boolean;
  /** Why the program can't be sent; empty when it verified (or has not been checked yet). */
  reasons: string[];
  onRetry: () => void;
};

type Timing = { rapidMmPerS: number; cutMmPerMin: number; pierceDelayS: number; approximate: boolean };

const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

/** Machine speeds in mm, from the INI, the cut feed pin and the selected material. */
function usePreviewTiming(): Timing {
  const maxVelocity = useAppStore((s) => s.iniRuntimeConfig?.max_linear_velocity);
  const unitsPerMm = useAppStore((s) => s.plasmaParameters?.unitsPerMm);
  const cutFeed = useAppStore((s) => s.plasmaPins.plasmac['cut-feed-rate']);
  const plasmaMaterials = useAppStore((s) => s.plasmaMaterials);
  const current = plasmaMaterials?.materials.find((m) => m.number === plasmaMaterials.selected);
  const cutSpeed = current?.cutSpeed;
  const pierceDelay = current?.pierceDelay;

  return useMemo(() => {
    const perMm = positive(unitsPerMm) ? unitsPerMm : null;
    let approximate = perMm === null;
    const scale = perMm ?? 1;
    let rapidMmPerS = FALLBACK_RAPID_MM_PER_S;
    if (positive(maxVelocity) && perMm !== null) rapidMmPerS = maxVelocity / perMm;
    else approximate = true;
    let cutMmPerMin = FALLBACK_CUT_MM_PER_MIN;
    if (positive(cutFeed) && perMm !== null) cutMmPerMin = cutFeed / perMm;
    else {
      approximate = true;
      if (positive(cutSpeed)) cutMmPerMin = cutSpeed / scale;
    }
    let pierceDelayS = 0;
    if (typeof pierceDelay === 'number' && Number.isFinite(pierceDelay) && pierceDelay >= 0) pierceDelayS = pierceDelay;
    else approximate = true;
    return { rapidMmPerS, cutMmPerMin, pierceDelayS, approximate };
  }, [maxVelocity, unitsPerMm, cutFeed, cutSpeed, pierceDelay]);
}

/** mm:ss; minutes keep counting past 59. */
function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** Plays back the interpreter-checked program: torch dot, play/pause, time slider and job time estimate. */
export function NestPreview({ toolpath, verifying, verified = false, reasons, onRetry }: NestPreviewProps) {
  const { t } = useTranslation('plasma');
  const timing = usePreviewTiming();
  const { rapidMmPerS, cutMmPerMin, pierceDelayS } = timing;
  const timeline = useMemo(
    () => (toolpath ? buildTimeline(toolpath, { rapidMmPerS, cutMmPerMin, pierceDelayS }) : null),
    [toolpath, rapidMmPerS, cutMmPerMin, pierceDelayS],
  );
  const totalS = timeline?.totalS ?? 0;
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const timeRef = useRef(0);

  const seek = (next: number) => {
    timeRef.current = next;
    setTime(next);
  };

  // A new program starts from the beginning, paused.
  useEffect(() => {
    seek(0);
    setPlaying(false);
  }, [timeline]);

  // Real time x1. The frame loop ends on pause, at the end of the job and on unmount.
  useEffect(() => {
    if (!playing || !timeline) return;
    let last: number | null = null;
    let frame = requestAnimationFrame(function step(now: number) {
      if (last !== null) {
        const next = Math.min(timeRef.current + Math.max(0, now - last) / 1000, timeline.totalS);
        seek(next);
        if (next >= timeline.totalS) {
          setPlaying(false);
          return;
        }
      }
      last = now;
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing, timeline]);

  const torch = timeline ? timeline.at(time) : null;
  // One numbered marker per pierce, in cut order; filled once playback has reached it.
  const pierces = toolpath?.pierces;
  const markers = useMemo(
    () =>
      (pierces ?? []).map((p, i) => {
        const at = timeline?.pierceTimes[i];
        return { x: p.at[0], y: p.at[1], label: String(i + 1), reached: at !== undefined && time >= at };
      }),
    [pierces, timeline, time],
  );

  const togglePlay = () => {
    if (!timeline) return;
    if (!playing && timeRef.current >= timeline.totalS) seek(0);
    setPlaying((p) => !p);
  };

  return (
    <div className="flex h-full min-h-0 flex-col gap-2 p-2" data-e2e="nest-preview">
      {verifying && (
        <p className="text-sm text-muted-foreground" data-e2e="nest-verifying">
          {t('nest.verifying')}
        </p>
      )}
      {!verifying && verified && reasons.length === 0 && (
        <p className="rounded-md border border-primary/50 p-2 text-xs font-semibold text-primary" data-e2e="nest-verify-ok">
          {t('nest.verifyOk')}
        </p>
      )}
      {!verifying && reasons.length > 0 && (
        <div className="flex flex-col gap-1 rounded-md border border-destructive/50 p-2 text-xs text-destructive">
          <p className="font-semibold">{t('nest.verifyFailed')}</p>
          <ul className="flex flex-col gap-0.5" data-e2e="nest-verify-reasons">
            {reasons.map((reason, i) => (
              <li key={i}>{reason}</li>
            ))}
          </ul>
          <button
            type="button"
            data-e2e="nest-verify-retry"
            onClick={onRetry}
            className="self-start font-semibold text-primary underline-offset-4 hover:underline"
          >
            {t('nest.verifyRetry')}
          </button>
        </div>
      )}

      <div className="min-h-0 flex-1">
        {toolpath ? (
          <ToolpathCanvas toolpath={toolpath} torch={torch} markers={markers} />
        ) : (
          !verifying && <p className="p-4 text-sm text-muted-foreground">{t('nest.noPreview')}</p>
        )}
      </div>

      <div className="flex items-center gap-3">
        <button
          type="button"
          data-e2e="nest-play"
          aria-pressed={playing}
          disabled={!timeline || totalS <= 0}
          onClick={togglePlay}
          className="min-w-[5.5rem] rounded-md border border-border/40 bg-card px-3 py-2 text-sm font-semibold uppercase tracking-wide hover:border-border/70 disabled:opacity-40"
        >
          {playing ? t('nest.pause') : t('nest.play')}
        </button>
        <input
          type="range"
          className="flex-1 accent-primary"
          data-e2e="nest-time"
          min={0}
          max={totalS}
          step="any"
          value={time}
          disabled={!timeline}
          onChange={(e) => seek(Math.min(Math.max(Number(e.target.value) || 0, 0), totalS))}
        />
        <span className="text-sm tabular-nums" data-e2e="nest-time-readout">
          {clock(time)} / {clock(totalS)}
        </span>
      </div>
      {timeline && (
        <p className="text-xs text-muted-foreground" data-e2e="nest-estimate">
          {t('nest.estimate', { time: clock(totalS) })}
          {timing.approximate && ` (${t('nest.approximate')})`}
        </p>
      )}
    </div>
  );
}
