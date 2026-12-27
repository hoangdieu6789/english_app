import {
  ArrowBigUp,
  ArrowLeft,
  ArrowRight,
  ArrowRightLeft,
  AudioLines,
  BookmarkPlus,
  Broom,
  CalendarDays,
  Castle,
  ChartLine,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CircleCheck,
  CircleStop,
  ClipboardCheck,
  CloudOff,
  Ellipsis,
  ExternalLink,
  Eye,
  EyeOff,
  Flame,
  Gamepad2,
  Globe,
  Headphones,
  History,
  House,
  Keyboard,
  Lamp,
  Lightbulb,
  Link2,
  LoaderCircle,
  LogOut,
  MessageCircle,
  Mic,
  Minus,
  Monitor,
  Moon,
  Mouth,
  NotebookPen,
  Pause,
  PenLine,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  ScrollText,
  Search,
  Settings,
  SkipForward,
  Snail,
  Sparkles,
  Star,
  Sun,
  Sunrise,
  Palette,
  Contrast,
  Copy,
  LockKeyhole,
  Crown,
  Landmark,
  LockOpen,
  ShieldCheck,
  Users,
  Target,
  Timer,
  Trash2,
  TrendingDown,
  TrendingUp,
  Trophy,
  Upload,
  User,
  Volume2,
  VolumeX,
  X,
  Zap,
  ZapOff,
  type LucideIcon,
} from "lucide-react";

/**
 * Every icon in the app, by meaning (one meaning = one icon). Lucide (MIT), line icons with the
 * same stroke everywhere. The Boltwise logo (components/brand.tsx) is the only filled mark.
 * Rules: chevronRight = go to another page (links, list rows); next = continue in a flow (buttons).
 */
export const ICONS = {
  // pages
  home: House,
  practice: Mic,
  history: History,
  review: NotebookPen,
  headphones: Headphones,
  notebook: NotebookPen,
  bookmark: BookmarkPlus,
  keyboard: Keyboard,
  eye: Eye,
  eyeOff: EyeOff,
  upload: Upload,
  link: Link2,
  externalLink: ExternalLink,
  trash: Trash2,
  rewind: RotateCcw,
  forward: RotateCw,
  search: Search,
  check: Check,
  pen: PenLine,
  progress: ChartLine,
  games: Gamepad2,
  pairs: AudioLines,
  mouth: Mouth, // mouth-shape guide (/sounds, "How to say it")
  mockTest: ClipboardCheck,
  more: Ellipsis,
  settings: Settings,
  // account and theme
  user: User,
  logout: LogOut,
  language: Globe,
  system: Monitor,
  light: Sun,
  dark: Moon,
  sun: Sunrise,
  palette: Palette,
  contrast: Contrast,
  // navigation
  next: ArrowRight,
  back: ArrowLeft,
  chevronRight: ChevronRight,
  chevronDown: ChevronDown,
  chevronUp: ChevronUp,
  close: X,
  show: Zap,
  hide: ZapOff,
  capsLock: ArrowBigUp,
  // actions and states
  record: Mic,
  stop: CircleStop,
  skip: SkipForward,
  listen: Volume2,
  mute: VolumeX,
  listenSlow: Snail,
  play: Play,
  compare: ArrowRightLeft, // sample, then the learner's own recording
  pause: Pause,
  refresh: RefreshCw,
  loading: LoaderCircle,
  loadFailed: CloudOff, // a request failed (components/error-state.tsx)
  ai: Sparkles,
  tip: Lightbulb,
  timer: Timer,
  done: CircleCheck,
  // stats
  streak: Zap,
  speakTime: MessageCircle,
  band: Star,
  accuracy: Target,
  best: Trophy,
  trendUp: TrendingUp,
  trendDown: TrendingDown,
  trendSame: Minus,
  week: CalendarDays,
  // games
  gameMatch: ScrollText,
  gameMeteor: Flame,
  gameBubble: Lamp,
  gameClimb: Castle,
  gameBroom: Broom,
  // admin console (SUB-001)
  admin: ShieldCheck,
  users: Users,
  copy: Copy,
  disable: LockKeyhole,
  enable: LockOpen,
  lock: LockKeyhole,
  premium: Crown,
  bank: Landmark,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

/** sm = next to text (buttons, links, labels); md = nav, top bar, icon buttons; lg = big actions, stat tiles. */
export const ICON_SIZES = { sm: 16, md: 20, lg: 24 } as const;
export type IconSize = keyof typeof ICON_SIZES;

export function Icon({
  name,
  size = "sm",
  spin = false,
  label,
  style,
}: {
  name: IconName;
  size?: IconSize;
  spin?: boolean;
  /** Only for an icon that carries meaning on its own; otherwise it is hidden from screen readers. */
  label?: string;
  style?: React.CSSProperties;
}) {
  const C = ICONS[name];
  return (
    <C
      size={ICON_SIZES[size]}
      strokeWidth={1.75}
      absoluteStrokeWidth
      className={spin ? "ds-icon ds-spin" : "ds-icon"}
      aria-hidden={label ? undefined : true}
      aria-label={label}
      role={label ? "img" : undefined}
      style={style}
    />
  );
}

export type IconTone = "primary" | "success" | "warning" | "info" | "danger";

/** The one tile style for stat icons: 44px, tinted background, colored line icon. */
export function IconTile({ name, tone = "primary" }: { name: IconName; tone?: IconTone }) {
  return (
    <span
      style={{
        width: 44,
        height: 44,
        flex: "none",
        borderRadius: "var(--ds-radius-lg)",
        background: tone === "primary" ? "var(--ds-primary-50)" : `var(--ds-${tone}-bg)`,
        color: `var(--ds-${tone})`,
        display: "grid",
        placeItems: "center",
      }}
    >
      <Icon name={name} size="lg" />
    </span>
  );
}
