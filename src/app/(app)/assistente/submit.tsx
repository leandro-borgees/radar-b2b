"use client";
import { useFormStatus } from "react-dom";
import { buttonCls } from "@/components/ui";

export function Submit({ children, pending: label }: { children: React.ReactNode; pending: string }) {
  const { pending } = useFormStatus();
  return <button className={buttonCls} disabled={pending}>{pending ? label : children}</button>;
}
