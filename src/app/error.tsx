"use client";
import { ErrorView } from "@/components/error-view";

export default function Error(props: { error: unknown; retry: () => void }) {
  return <main className="mx-auto max-w-md p-8"><ErrorView {...props} /></main>;
}
