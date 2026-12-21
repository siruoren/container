<template>
  <svg class="host-art" viewBox="0 0 300 210" aria-hidden="true" fill="none">
    <defs>
      <linearGradient id="top" x2="1" y2="1">
        <stop stop-color="#fcfdff" /><stop offset="1" stop-color="#b9c9ff" />
      </linearGradient>
      <linearGradient id="face" x2="1" y2="0">
        <stop stop-color="#818cf8" /><stop offset="1" stop-color="#5552d4" />
      </linearGradient>
      <pattern id="grid" width="48" height="24" patternUnits="userSpaceOnUse">
        <path d="M0 12 24 0 48 12 24 24Z" stroke="currentColor" stroke-opacity=".14" />
      </pattern>
      <g id="blade">
        <path d="M90 55v20q0 4 5 7l60 30q5 3 10 0l60-30q5-3 5-7V55" fill="#373ba2" />
        <path d="M90 55v20q0 4 5 7l60 30 5 1V90Z" fill="url(#face)" />
        <path d="m94 50 61-30q5-3 10 0l61 30q8 5 0 10l-61 30q-5 3-10 0L94 60q-8-5 0-10Z" fill="url(#top)" stroke="#fff" stroke-width="2" />
        <path d="m103 72 24 12" stroke="#eef2ff" stroke-width="3" stroke-linecap="round" />
        <circle cx="145" cy="93" r="2.8" fill="#67f8d2" />
        <path d="m181 92 32-16" stroke="#7176e6" stroke-width="3" stroke-linecap="round" />
      </g>
    </defs>
    <rect width="300" height="210" fill="url(#grid)" />
    <path d="m20 118 26-13 114 57 124-62M36 184l72-36M200 141l75 38" stroke="currentColor" stroke-width="1.5" opacity=".55" />
    <g fill="currentColor"><circle cx="46" cy="105" r="3" /><circle cx="275" cy="179" r="3" /><circle cx="36" cy="184" r="3" /></g>
    <path d="m160 108 80 40-80 40-80-40Z" fill="#505cd5" opacity=".15" />
    <use href="#blade" y="64" /><use href="#blade" y="33" /><use href="#blade" y="2" />
    <path d="m132 57 28-14 28 14-28 14Zm14-7 28 14m-14-7v14" stroke="#6670da" stroke-width="3" stroke-linejoin="round" />
  </svg>
</template>
