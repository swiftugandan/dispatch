import { useEffect, useState } from 'react';
import { ACTOR_PORTRAITS } from '../lib/actors';
import { ACTOR_ROSTER, type ActorId } from '@dispatch/contracts';

interface ActorAvatarProps {
  actorId: ActorId;
  size?: 'xs' | 'sm' | 'md' | 'lg';
  active?: boolean;
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<ActorAvatarProps['size']>, string> = {
  xs: 'w-6 h-6 text-[10px]',
  sm: 'w-8 h-8 text-xs',
  md: 'w-11 h-11 text-sm',
  lg: 'w-14 h-14 text-base',
};

export function ActorAvatar({ actorId, size = 'md', active = false, className = '' }: ActorAvatarProps) {
  const [imgError, setImgError] = useState(false);
  const meta = ACTOR_ROSTER[actorId];
  const src = ACTOR_PORTRAITS[actorId];

  useEffect(() => {
    setImgError(false);
  }, [src]);

  return (
    <div className={`relative inline-flex shrink-0 ${className}`}>
      {active && (
        <span
          aria-hidden="true"
          className="absolute inset-0 rounded-full animate-actor-working pointer-events-none"
          style={{ boxShadow: `0 0 0 2.5px ${meta.accentHex}` }}
        />
      )}
      <div
        className={`${SIZE_CLASSES[size]} rounded-full overflow-hidden flex items-center justify-center font-semibold bg-[#EEF0F3] select-none`}
        style={{
          boxShadow: active
            ? `0 0 0 2px ${meta.accentHex}`
            : '0 0 0 1px rgba(17, 19, 24, 0.1)',
          color: meta.textColor,
          backgroundColor: imgError ? meta.ringBg : '#EEF0F3',
        }}
        title={`${meta.name} — ${meta.role}`}
      >
        {!imgError ? (
          <img
            src={src}
            alt={`${meta.name}, ${meta.role}`}
            decoding="async"
            onError={() => setImgError(true)}
            className="w-full h-full object-cover object-top"
          />
        ) : (
          <span>{meta.name.slice(0, 1)}</span>
        )}
      </div>
    </div>
  );
}
