import { LAND_TONE_CLASSES, type LandStatus } from '../../lib/landState';

export function LandStateChip({ status, className = '' }: { status: LandStatus; className?: string }) {
  const tone = LAND_TONE_CLASSES[status.tone];
  return (
    <span
      title={status.detail}
      className={`inline-flex items-center gap-1.5 px-1.5 py-0.5 rounded-md text-[11px] font-medium whitespace-nowrap tabular-nums ${tone.chip} ${className}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${tone.dot}`} aria-hidden="true" />
      {status.label}
    </span>
  );
}
