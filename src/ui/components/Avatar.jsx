import React, { useState, useEffect } from 'react';
import { Lock, Instagram } from 'lucide-react';
import { avatarColorForKey, initialsForName, isValidHttpUrl } from '../../shared/constants.js';

export function Avatar({ name, avatarUrl, seedKey, isE2ee = false, platform = 'facebook', size = 48 }) {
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

      {size >= 36 && platform === 'instagram' && (
        <span className="fb-e2ee-dot ig-dot" data-tip="Instagram Direct">
          <Instagram size={10} strokeWidth={2.4} />
        </span>
      )}
      {size >= 36 && platform !== 'instagram' && isE2ee && (
        <span className="fb-e2ee-dot" data-tip="Mã hóa đầu cuối (E2EE)">
          <Lock size={10} strokeWidth={2.4} />
        </span>
      )}
    </div>
  );
}
