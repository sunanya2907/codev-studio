"use client";
import { useEffect, useState } from "react";

/**
 * An open/closed setting remembered in this browser (localStorage "1" / "0"), open by default. `loaded` turns true once the
 * saved value has been read, so a panel can wait for it instead of flashing open and then closing on a refresh.
 */
export function usePersistentToggle(key: string): [open: boolean, setOpen: (open: boolean) => void, loaded: boolean] {
  const [open, setOpenState] = useState(true);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    try {
      if (window.localStorage.getItem(key) === "0") setOpenState(false);
    } catch {
      /* storage blocked: keep the default (open) */
    }
    setLoaded(true);
  }, [key]);
  const setOpen = (value: boolean) => {
    setOpenState(value);
    try {
      window.localStorage.setItem(key, value ? "1" : "0");
    } catch {
      /* storage blocked: still works for this visit */
    }
  };
  return [open, setOpen, loaded];
}
