import type { CssOptions } from '@stacksjs/ts-css/engine'

const ROLES = [
  'fg', 'fg-strong', 'fg-muted', 'fg-soft', 'fg-subtle',
  'page', 'content', 'panel', 'field', 'surface', 'surface-raised', 'surface-sunken',
  'surface-hover', 'surface-raised-hover', 'surface-sunken-hover', 'field-hover',
  'inverse', 'inverse-ink', 'line', 'line-strong', 'line-hover', 'link', 'link-hover',
  ...['accent', 'info', 'success', 'warning', 'danger', 'secondary'].flatMap(tone => [
    tone, `${tone}-solid`, `${tone}-solid-hover`, `${tone}-ink`, `${tone}-soft`, `${tone}-soft-ink`,
  ]),
  'danger-fg', 'danger-line',
] as const

const roles = Object.fromEntries(ROLES.map(role => [role, `var(--ihq-color-${role})`]))

const TEXT_SIZES = ['xs', 'sm', 'base', 'lg', 'xl', '2xl', '3xl', '4xl', '5xl'] as const
const fontSize = Object.fromEntries(
  TEXT_SIZES.map((size): [string, [string, { lineHeight: string }]] => [
    size,
    [`var(--ihq-text-${size})`, { lineHeight: `var(--ihq-leading-${size})` }],
  ]),
)

export default {
  content: [
    './resources/views/**/*.{stx,html}',
    './resources/**/*.{stx,html}',
    './storage/framework/defaults/resources/views/**/*.{stx,html}',
    './storage/framework/defaults/resources/components/**/*.{stx,html}',
    './node_modules/@stacksjs/error-handling/dist/views/**/*.{stx,html}',
  ],
  minify: false,
  theme: {
    fontFamily: {
      sans: ['var(--ihq-font-sans)'],
      mono: ['var(--ihq-font-mono)'],
    },
    fontSize,
    boxShadow: {
      xs: 'var(--ihq-shadow-xs)',
      sm: 'var(--ihq-shadow-sm)',
      DEFAULT: 'var(--ihq-shadow-sm)',
      md: 'var(--ihq-shadow-md)',
      lg: 'var(--ihq-shadow-lg)',
      xl: 'var(--ihq-shadow-xl)',
    },
    extend: {
      colors: roles,
      borderRadius: {
        control: 'var(--ihq-radius-control)',
        panel: 'var(--ihq-radius-panel)',
        pill: 'var(--ihq-radius-pill)',
      },
    },
  },
} satisfies CssOptions
