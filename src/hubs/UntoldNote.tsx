import { useEffect, useState } from "react";
import { deskState } from "../restore/boot";
import { useUi } from "../shell/ui";
import { ProblemNote } from "../ui/ProblemNote";
import { dropUntold, gatherUntold, untoldWords, type Untold } from "./untold";

const ofPhones = (all: Untold[]) => all.filter((u) => u.phonesOnly);

/** The removed phones that a workspace may still have, said from Desk's start
 *  until it is read; while Settings is open, its Workspaces says it. */
export function UntoldNote() {
  const inSettings = useUi((u) => u.settings !== null);
  const [untold, setUntold] = useState<Untold[]>([]);
  useEffect(() => {
    if (inSettings) return;
    let live = true;
    void gatherUntold(deskState).then((all) => live && setUntold(ofPhones(all)));
    return () => {
      live = false;
      setUntold([]);
    };
  }, [inSettings]);
  const [first] = untold;
  if (!first) return null;
  return (
    <div className="toast toast-error toast-problem" role="alert">
      <ProblemNote problem={{ plain: untoldWords(first, false) }} onDone={() => setUntold(ofPhones(dropUntold(deskState, first)))} />
    </div>
  );
}
