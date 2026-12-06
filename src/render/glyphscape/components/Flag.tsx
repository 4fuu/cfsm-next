import { useState } from "react"
import { getPublicAssetUrl } from "@/lib/cfsmConfig"
import { cn } from "@/lib/utils"

const FLAG_CODES = new Set("ad ae af ag ai al am ao aq ar arab as asean at au aw ax az ba bb bd be bf bg bh bi bj bl bm bn bo bq br bs bt bv bw by bz ca cc cd cefta cf cg ch ci ck cl cm cn co cp cr cu cv cw cx cy cz de dg dj dk dm do dz eac ec ee eg eh er es es-ct es-ga es-pv et eu fi fj fk fm fo fr ga gb gb-eng gb-nir gb-sct gb-wls gd ge gf gg gh gi gl gm gn gp gq gr gs gt gu gw gy hk hm hn hr ht hu ic id ie il im in io iq ir is it je jm jo jp ke kg kh ki km kn kp kr kw ky kz la lb lc li lk lr ls lt lu lv ly ma mc md me mf mg mh mk ml mm mn mo mp mq mr ms mt mu mv mw mx my mz na nc ne nf ng ni nl no np nr nu nz om pa pc pe pf pg ph pk pl pm pn pr ps pt pw py qa re ro rs ru rw sa sb sc sd se sg sh sh-ac sh-hl sh-ta si sj sk sl sm sn so sr ss st sv sx sy sz tc td tf tg th tj tk tl tm tn to tr tt tv tw tz ua ug um un us uy uz va vc ve vg vi vn vu wf ws xk xx ye yt za zm zw".split(" "))

/** The flag file for a region code, as the hub's own `getFlagRegionCode` picks it: TW shows the CN flag. */
export function flagFile(code: string): string {
  const clean = String(code || "").trim().toLowerCase()
  return clean === "tw" ? "cn" : clean
}

/** Country flag served from CF-Server-Monitor `/flags/{code}.svg`, hidden cleanly if missing. */
export function Flag({ code, apiBase, className }: { code: string; apiBase?: string; className?: string }) {
  const [failed, setFailed] = useState(false)
  const clean = flagFile(code)
  if (!clean || !FLAG_CODES.has(clean) || failed) return null
  const src = getPublicAssetUrl(`flags/${encodeURIComponent(clean)}.svg`, apiBase)
  return (
    <img
      src={src}
      alt={code}
      data-tip={code.toUpperCase()}
      onError={() => setFailed(true)}
      className={cn("shrink-0 ring-1 ring-foreground/10", className ?? "h-3 w-4.5 rounded-[2px]")}
    />
  )
}

export const hasFlag = (code: string) => /^[A-Z]{2}$/i.test(String(code || "").trim())
