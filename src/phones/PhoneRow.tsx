import { useRef, useState } from "react";
import type { Phone } from "../hub/phones";
import { RenameField } from "../ui/RenameField";
import { SwitchRow } from "../ui/SwitchRow";
import { useFocusAfter } from "../ui/useFocusAfter";
import { PhoneIcon } from "./PhoneIcon";
import { MAY_RUN, MAY_RUN_OFF, MAY_RUN_ON, seenText } from "./words";

/** A phone connected to this computer: when it was last here, its name, what
 *  it may do, and its removal. */
export function PhoneRow({
  phone,
  allMayRun,
  saving,
  onRename,
  onMayRun,
  onRemove,
}: {
  phone: Phone;
  allMayRun: boolean;
  saving: boolean;
  onRename: (name: string) => void;
  onMayRun: (on: boolean) => void;
  onRemove: () => void;
}) {
  const [renaming, setRenaming] = useState(false);
  const rename = useRef<HTMLButtonElement>(null);
  useFocusAfter(renaming, rename);
  const done = (name: string | null) => {
    setRenaming(false);
    const next = name?.trim();
    if (next && next !== phone.name) onRename(next);
  };
  return (
    <li className="phone-row">
      <div className="phone-row-head">
        <PhoneIcon />
        <span className="phone-row-text">
          {renaming ? <RenameField label={`Name of ${phone.name}`} initial={phone.name} mono={false} onDone={done} /> : <b className="phone-name">{phone.name}</b>}
          <span className="small muted">{seenText(phone)}</span>
        </span>
        {!renaming && (
          <button ref={rename} type="button" className="btn btn-sm btn-ghost" aria-label={`Rename ${phone.name}`} disabled={saving} onClick={() => setRenaming(true)}>
            Rename
          </button>
        )}
        <button type="button" className="btn btn-sm" aria-label={`Remove ${phone.name}`} disabled={saving} onClick={onRemove}>
          Remove
        </button>
      </div>
      <SwitchRow
        label={
          <>
            {MAY_RUN} <span className="sr-only">from {phone.name}</span>
          </>
        }
        sub={allMayRun ? (phone.mayRun ? MAY_RUN_ON : MAY_RUN_OFF) : "Off for all your phones, below."}
        on={allMayRun && phone.mayRun}
        disabled={!allMayRun}
        saving={saving}
        onChange={onMayRun}
      />
    </li>
  );
}
