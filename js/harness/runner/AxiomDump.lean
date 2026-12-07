import UorXJs.Js.Driver
import UorXJs.Js.Library
open Lean Elab Command in
#eval show CommandElabM Unit from do
  let env ← getEnv
  let mut out := #[]
  for (n, ci) in env.constants.toList do
    if (`UorXJs.Js).isPrefixOf n && !n.isInternal then
      match ci with
      | .defnInfo _ | .thmInfo _ =>
        let axs ← liftCoreM (Lean.collectAxioms n)
        if axs.size > 0 then
          out := out.push s!"{n}\t{",".intercalate (axs.toList.map toString)}"
      | _ => pure ()
  IO.FS.writeFile "axioms.txt" ("\n".intercalate out.toList)
