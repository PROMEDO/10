/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';

interface VerifiedPartnerNameProps {
  name: string;
  verified?: boolean;
  badgeSize?: number;
  gap?: number;
  truncate?: boolean;
  className?: string;
}

/**
 * Renders the partner name with the green verification badge ALWAYS positioned
 * to the physical LEFT of the name (regardless of Arabic RTL or English LTR).
 */
export const VerifiedPartnerName: React.FC<VerifiedPartnerNameProps> = ({
  name,
  verified,
  badgeSize = 18,
  gap = 5,
  truncate = false,
  className,
}) => {
  if (!verified) {
    return <>{name}</>;
  }

  return (
    <span
      className={className ? `mp-verified-partner-name ${className}` : 'mp-verified-partner-name'}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: `${gap}px`,
        direction: 'ltr',
        unicodeBidi: 'isolate',
        maxWidth: '100%',
        verticalAlign: 'middle',
        lineHeight: 1.08,
      }}
    >
      <img
        src="/assets/verified-badge.png"
        alt="شريك موثق"
        title="شريك موثق"
        decoding="async"
        className="mp-verified-partner-badge"
        style={{
          width: `${badgeSize}px`,
          height: `${badgeSize}px`,
          objectFit: 'contain',
          flexShrink: 0,
          display: 'block',
        }}
      />
      <span
        dir="auto"
        className="mp-verified-partner-text"
        style={
          truncate
            ? {
                minWidth: 0,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                lineHeight: 1.12,
              }
            : { minWidth: 0, lineHeight: 1.12 }
        }
      >
        {name}
      </span>
    </span>
  );
};
