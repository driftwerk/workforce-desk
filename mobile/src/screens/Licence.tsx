import { useEffect, useState } from "react";
import { LICENCES, type Licence as Words, type LicencesOf } from "../licences";
import { Bar } from "../ui";

/** The full licences of one part of the app. */
export function Licence({ of }: { of: LicencesOf }) {
  const { title, load } = LICENCES[of];
  const [licences, setLicences] = useState<Words[] | null>(null);
  useEffect(() => {
    let isShown = true;
    void load().then((all) => isShown && setLicences(all));
    return () => {
      isShown = false;
    };
  }, [load]);
  return (
    <main className="screen notices">
      <Bar title={title} />
      {licences?.map(({ of: names, licence, text }, i) => (
        <section key={i} className="licence">
          {names.length > 0 && <h2>{names.join(", ")}</h2>}
          {licence && <p className="muted">{licence}</p>}
          <pre>{text}</pre>
        </section>
      ))}
    </main>
  );
}
