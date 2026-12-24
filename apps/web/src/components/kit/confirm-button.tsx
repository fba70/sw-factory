"use client";

import { type ComponentProps, type ReactNode, useState } from "react";
import { AlertDialog, AlertDialogClose, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogPopup, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";

/**
 * A button that asks before it runs an action that cannot be undone. The action gets `fields` as its form, so a server
 * action that redirects still navigates.
 */
export function ConfirmButton({
  action,
  fields,
  title,
  body,
  confirm,
  children,
  ...trigger
}: {
  action: (form: FormData) => void | Promise<void>;
  fields: Record<string, string>;
  title: ReactNode;
  body: ReactNode;
  confirm: string;
  children: ReactNode;
} & Omit<ComponentProps<typeof Button>, "action" | "children" | "type">) {
  const [pending, setPending] = useState(false);
  return (
    <AlertDialog>
      <AlertDialogTrigger render={<Button type="button" {...trigger} />}>{children}</AlertDialogTrigger>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{body}</AlertDialogDescription>
        </AlertDialogHeader>
        <form action={action} onSubmit={() => setPending(true)}>
          {Object.entries(fields).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="ghost" />}>Keep</AlertDialogClose>
            <Button type="submit" variant="destructive" disabled={pending}>
              {pending ? <Spinner /> : null}
              {confirm}
            </Button>
          </AlertDialogFooter>
        </form>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
