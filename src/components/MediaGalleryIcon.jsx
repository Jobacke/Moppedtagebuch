import React from 'react';

/**
 * Eigenes Foto-&-Video-Icon (gestapelte Fotokarte hinten + Videokarte mit Play-Symbol vorne).
 * Sauber ohne sich kreuzende Linien – bleibt auch bei 15–16 px gestochen scharf lesbar.
 */
export default function MediaGalleryIcon({ size = 24, strokeWidth = 1.9, className, ...rest }) {
    return (
        <svg
            xmlns="http://www.w3.org/2000/svg"
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={strokeWidth}
            strokeLinecap="round"
            strokeLinejoin="round"
            className={className}
            aria-hidden="true"
            {...rest}
        >
            {/* Hintere Fotokarte (sauber ausgeschnitten, damit nichts kollidiert) */}
            <path d="M 8 15.8 H 4.2 A 2.2 2.2 0 0 1 2 13.6 V 5.7 A 2.2 2.2 0 0 1 4.2 3.5 H 14.3 A 2.2 2.2 0 0 1 16.5 5.7 V 9" />
            <circle cx="6.2" cy="7.6" r="1.25" fill="currentColor" stroke="none" />
            <path d="M 2.4 13.2 L 5.8 10.2 L 7.8 11.8" />

            {/* Vordere Videokarte mit klarem, gefülltem Play-Dreieck */}
            <rect x="8.5" y="9.5" width="13.5" height="11" rx="2.4" />
            <path
                d="M 13.6 12.2 L 18.4 15 L 13.6 17.8 Z"
                fill="currentColor"
                stroke="currentColor"
                strokeWidth="1.2"
                strokeLinejoin="round"
            />
        </svg>
    );
}
