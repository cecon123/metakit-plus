import React, { useState, useEffect } from 'react';
import { Instagram } from 'lucide-react';
import { avatarColorForKey, initialsForName, isValidHttpUrl } from '../../shared/constants.js';

export function Avatar({ name, avatarUrl, seedKey, platform = 'facebook', size = 48, showPlatformBadge = false }) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [avatarUrl]);

  const showImg = !imgFailed && isValidHttpUrl(avatarUrl);

  return (
    <div className="fb-avatar-wrap" style={{ width: size, height: size }}>
      {showImg ? (
        <img
          className="fb-avatar"
          style={{ width: size, height: size }}
          src={avatarUrl}
          alt={name || ''}
          onError={() => setImgFailed(true)}
        />
      ) : (
        <div
          className="fb-avatar"
          style={{
            width: size,
            height: size,
            fontSize: Math.round(size * 0.35),
            background: avatarColorForKey(seedKey || name),
          }}
        >
          {initialsForName(name)}
        </div>
      )}

      {showPlatformBadge && size >= 40 && platform === 'instagram' && (
        <span className="fb-platform-dot ig" aria-label="Instagram Direct">
          <Instagram size={10} strokeWidth={2.4} />
        </span>
      )}
    </div>
  );
}
