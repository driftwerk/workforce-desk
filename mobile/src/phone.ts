import { useEffect } from "react";
import { create } from "zustand";
import { phoneName } from "./native";

const KEPT = "phone-name";

interface PhoneName {
  /** What this phone is called on a computer it connects to; null until its
   *  own is known. */
  name: string | null;
  set: (name: string) => void;
}

export const usePhoneNames = create<PhoneName>((set) => ({
  name: localStorage.getItem(KEPT),
  set: (name) => {
    localStorage.setItem(KEPT, name);
    set({ name });
  },
}));

/** The name the person gave this phone, else its model. */
const readPhoneName = async (): Promise<void> => {
  if (usePhoneNames.getState().name !== null) return;
  const name = await phoneName().catch((e: unknown) => {
    console.warn("the phone’s model couldn’t be read:", e);
    return "iPhone";
  });
  usePhoneNames.setState((now) => ({ name: now.name ?? name }));
};

/** What this phone is called where it is connected; null until it is known. */
export const usePhoneName = (): string | null => {
  useEffect(() => void readPhoneName(), []);
  return usePhoneNames((s) => s.name);
};
