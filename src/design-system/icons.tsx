import {
  Activity, Archive, ArchiveRestore, ArrowDownLeft, ArrowLeft, ArrowLeftRight, ArrowRight, ArrowUpRight, Baby, Banknote, Bell, Briefcase,
  Building2, Calendar, Car, ChartColumn, ChartPie, Check, ChevronDown, ChevronRight, CircleAlert, CircleCheck, CircleHelp, Clapperboard, Clock,
  Coffee, Copy, CreditCard, Dog, Dumbbell, Eye, EyeOff, FileText, FileUp, Fuel, Gift, GraduationCap, HandCoins, HardDriveDownload,
  HardDriveUpload, HeartPulse, History, House, Info, KeyRound, Landmark, Layers, ListChecks, Lock, LogOut, MessageSquare, Pencil, Percent,
  PiggyBank, Plane, Plus, Receipt, RefreshCw, Scale, Search, Settings, Shield, Shirt, ShoppingBag, ShoppingCart, SlidersHorizontal, Smartphone,
  Sparkles, Tag, Trash2, TriangleAlert, Undo2, User, Users, Utensils, Wallet, Wifi, WifiOff, Wrench, X,
  type LucideIcon,
} from 'lucide-react-native';
import { colors, size } from './tokens';

/** The only Lucide import in the app (DESIGN_SYSTEM §5). Names are kebab-case, as stored for categories. */
const ICONS = {
  activity: Activity, archive: Archive, 'archive-restore': ArchiveRestore, 'arrow-down-left': ArrowDownLeft, 'arrow-left': ArrowLeft,
  'arrow-left-right': ArrowLeftRight, 'arrow-right': ArrowRight, 'arrow-up-right': ArrowUpRight, baby: Baby, banknote: Banknote, bell: Bell,
  briefcase: Briefcase, 'building-2': Building2, calendar: Calendar, car: Car, 'chart-column': ChartColumn, 'chart-pie': ChartPie, check: Check,
  'chevron-down': ChevronDown, 'chevron-right': ChevronRight, 'circle-alert': CircleAlert, 'circle-check': CircleCheck, 'circle-help': CircleHelp,
  clapperboard: Clapperboard, clock: Clock, coffee: Coffee, copy: Copy, 'credit-card': CreditCard, dog: Dog, dumbbell: Dumbbell, eye: Eye,
  'eye-off': EyeOff, 'file-text': FileText, 'file-up': FileUp, fuel: Fuel, gift: Gift, 'graduation-cap': GraduationCap, 'hand-coins': HandCoins,
  'hard-drive-download': HardDriveDownload, 'hard-drive-upload': HardDriveUpload, 'heart-pulse': HeartPulse, history: History, home: House,
  info: Info, 'key-round': KeyRound, landmark: Landmark, layers: Layers, 'list-checks': ListChecks, lock: Lock, 'log-out': LogOut,
  'message-square': MessageSquare, pencil: Pencil, percent: Percent, 'piggy-bank': PiggyBank, plane: Plane, plus: Plus, receipt: Receipt,
  'refresh-cw': RefreshCw, scale: Scale, search: Search, settings: Settings, shield: Shield, shirt: Shirt, 'shopping-bag': ShoppingBag,
  'shopping-cart': ShoppingCart, 'sliders-horizontal': SlidersHorizontal, smartphone: Smartphone, sparkles: Sparkles, tag: Tag, 'trash-2': Trash2,
  'triangle-alert': TriangleAlert, 'undo-2': Undo2, user: User, users: Users, utensils: Utensils, wallet: Wallet, wifi: Wifi, 'wifi-off': WifiOff, wrench: Wrench, x: X,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

export const isIconName = (name: string): name is IconName => name in ICONS;

export function Icon({ name, color = colors.white, size: s = size.icon }: { name: IconName | string; color?: string; size?: number }) {
  const Cmp = isIconName(name) ? ICONS[name] : CircleHelp;
  return <Cmp color={color} size={s} strokeWidth={1.75} />;
}
