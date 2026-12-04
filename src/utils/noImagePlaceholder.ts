/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */


import { useEffect, useState } from 'react';

export const NO_IMAGE_LIGHT_URL = '/assets/aistudio/__1_df268fd0.png';
export const NO_IMAGE_DARK_URL = '/assets/aistudio/__2_3f29006c.png';

export function getNoImagePlaceholderUrl(isLight: boolean): string {
  return isLight ? NO_IMAGE_LIGHT_URL : NO_IMAGE_DARK_URL;
}

export function getNoImageBgColor(isLight: boolean): string {
  return isLight ? '#ffffff' : '#1a1a1a';
}

export function applyNoImagePlaceholderOnError(
  e: React.SyntheticEvent<HTMLImageElement>,
  isLight: boolean
): void {
  const img = e.currentTarget;
  if (img.dataset.fbApplied === '1') return;
  img.dataset.fbApplied = '1';
  img.src = getNoImagePlaceholderUrl(isLight);
  img.classList.add('mp-noimg-fallback');
  img.style.background = getNoImageBgColor(isLight);
}

export function useDocumentIsLight(): boolean {
  const readIsLight = () => {
    if (typeof document === 'undefined') return true;
    return document.documentElement.getAttribute('data-theme') !== 'dark';
  };

  const [isLight, setIsLight] = useState<boolean>(readIsLight);

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return;
    setIsLight(readIsLight());
    const observer = new MutationObserver(() => {
      setIsLight(readIsLight());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, []);

  return isLight;
}
