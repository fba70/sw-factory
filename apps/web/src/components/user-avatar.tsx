import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";

const SIZE = { sm: "size-5 text-[10px]", md: "size-8 text-xs" } as const;

/** One initial on a neutral tile, the same for a person in the sidebar, on Members and on Account. */
export const initialOf = (login: string) => (login.match(/[a-z0-9]/i)?.[0] ?? "?").toUpperCase();

export function UserAvatar({ login, size = "md", className }: { login: string; size?: keyof typeof SIZE; className?: string }) {
  return (
    <Avatar className={cn("shrink-0", SIZE[size], className)}>
      <AvatarFallback className="bg-muted font-medium text-foreground">{initialOf(login)}</AvatarFallback>
    </Avatar>
  );
}
