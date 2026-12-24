"use client";

import type { DiffFile } from "@factory/driver/lens";
import { CheckIcon, FileDiffIcon, FileMinusIcon, FilePlusIcon, FolderIcon, type LucideIcon, MessageSquareIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { TreeNode } from "./lines";

const STATUS: Record<DiffFile["status"], { icon: LucideIcon; className: string }> = {
  added: { icon: FilePlusIcon, className: "text-success-foreground" },
  modified: { icon: FileDiffIcon, className: "text-warning-foreground" },
  deleted: { icon: FileMinusIcon, className: "text-destructive-foreground" },
};

interface FileTreeProps {
  tree: TreeNode[];
  active: string | null;
  viewed: ReadonlySet<string>;
  comments: ReadonlyMap<string, number>;
  onSelect: (path: string) => void;
}

/** The changed files by folder. A row names its status, its comments and its size, or a check once viewed. */
export function FileTree({ tree, active, viewed, comments, onSelect }: FileTreeProps) {
  const rows = (nodes: TreeNode[], depth: number) =>
    nodes.map((node) => {
      const indent = { paddingInlineStart: 8 + depth * 14 };
      if (node.file === null) {
        return (
          <li key={`dir:${node.path}`}>
            <div className="flex h-7 items-center gap-1.5 text-xs text-muted-foreground" style={indent}>
              <FolderIcon aria-hidden className="size-3.5 shrink-0" />
              <span className="truncate font-mono">{node.name}</span>
            </div>
            <ul className="flex flex-col gap-0.5">{rows(node.children, depth + 1)}</ul>
          </li>
        );
      }
      const { icon: Icon, className } = STATUS[node.file.status];
      const count = comments.get(node.path) ?? 0;
      const seen = viewed.has(node.path);
      return (
        <li key={node.path}>
          <button
            type="button"
            aria-current={active === node.path || undefined}
            onClick={() => onSelect(node.path)}
            style={indent}
            className={cn(
              "flex h-7 w-full cursor-pointer items-center gap-2 rounded-md pe-2 text-left text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
              active === node.path ? "bg-accent font-medium text-foreground" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
            )}
          >
            <Icon aria-label={node.file.status} className={cn("size-3.5 shrink-0", className)} />
            <span className={cn("min-w-0 flex-1 truncate", seen && "text-muted-foreground")}>{node.name}</span>
            {count > 0 ? (
              <span className="flex items-center gap-0.5 text-[11px] text-muted-foreground tabular-nums" aria-label={`${count} ${count === 1 ? "comment" : "comments"}`}>
                <MessageSquareIcon aria-hidden className="size-3" />
                {count}
              </span>
            ) : null}
            {seen ? (
              <CheckIcon aria-label="Viewed" className="size-3.5 shrink-0 text-success-foreground" />
            ) : (
              <span className="shrink-0 font-mono text-[10px] tabular-nums">
                <span className="text-success-foreground">+{node.file.additions}</span>
                {node.file.deletions > 0 ? <span className="ms-1 text-destructive-foreground">−{node.file.deletions}</span> : null}
              </span>
            )}
          </button>
        </li>
      );
    });
  return (
    <nav aria-label="Changed files">
      <ul className="flex flex-col gap-0.5">{rows(tree, 0)}</ul>
    </nav>
  );
}
