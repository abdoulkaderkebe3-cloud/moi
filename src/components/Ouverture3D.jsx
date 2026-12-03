import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useGLTF, useTexture, useAnimations, useProgress, RoundedBox } from "@react-three/drei";
import * as THREE from "three";
import gsap from "gsap";
import { useLang } from "../context/LanguageContext";
import SceneErrorBoundary from "./SceneErrorBoundary";

// Ouverture du site, jouée avant le rideau d'index.html. Même chorégraphie
// que codeofsagar.in, relevée dans leur code : deux mains de statue dans le
// ciel s'approchent comme dans la Création d'Adam, la caméra se rapproche,
// Kader (avatar Avaturn riggé dans Mixamo) saute de la main du haut, atterrit
// sur celle du bas, s'assoit, l'ordinateur apparaît et il tape. Puis le
// rideau prend le relais. Ce module est chargé en `lazy` : three, fiber et
// drei n'arrivent qu'avec lui.

const DOSSIER = "/intro/";
const FICHIERS = {
  avatar: DOSSIER + "avatar.glb",
  saut: DOSSIER + "saut.glb",
  assis: DOSSIER + "assis.glb",
  tape: DOSSIER + "tape.glb",
};

// Réglages tirés des images des mains : `bout` est le bout de l'index et
// `siege` l'endroit où Kader s'assoit, en coordonnées de l'image (0 à 1,
// depuis le coin haut gauche). À recaler si les images changent.
const MAINS = {
  gauche: { src: DOSSIER + "main-gauche.webp", bout: [0.933, 0.308], siege: [0.77, 0.255] },
  droite: { src: DOSSIER + "main-droite.webp", bout: [0.096, 0.728] },
};

// Hauteur des hanches au-dessus des pieds à la fin de « Stand To Sit » (en
// mètres de l'avatar, 0,58 m chez Mixamo mis à l'échelle) : sur un doigt, ce
// sont les jambes qui pendent.
const HANCHES_ASSIS = 0.55;
// « Jumping Down » démarre debout sur un rebord de 30 cm : ce rebord, c'est
// le bout du doigt de la main du haut.
const REBORD_SAUT = 0.3;
// Hanches au repos : 1,043 m chez Mixamo, 0,984 m chez l'avatar Avaturn.
const ECHELLE_HANCHES = 0.984 / 1.043;
const TAILLE_AVATAR = 1.75;
// Scène de nuit : bronze sous la lune, lueur de l'écran sur Kader.
const TEINTE_LUNE = "#8d98b5";
const LUEUR_ECRAN = 2.5;

// Mise en page selon l'écran, en unités du monde (largeur et hauteur visibles
// au plan z = 0). Les mains sont placées par le bout de leur index. Au repos,
// les bords coupés des avant-bras restent hors de l'écran (bas gauche pour
// la main gauche, haut droit pour la droite).
function mise(vw, vh) {
  const tel = vw / vh < 0.8;
  return {
    tel,
    loin: {
      gauche: { l: (tel ? 0.75 : 0.36) * vw, bout: [-0.9 * vw, -0.7 * vh] },
      droite: { l: (tel ? 0.75 : 0.36) * vw, bout: [0.9 * vw, 0.7 * vh] },
    },
    proche: {
      gauche: { l: (tel ? 0.75 : 0.36) * vw, bout: [-0.025 * vw, -0.02 * vh] },
      droite: { l: (tel ? 0.75 : 0.36) * vw, bout: [0.025 * vw, 0.02 * vh] },
    },
    repos: {
      gauche: { l: (tel ? 1.3 : 0.62) * vw, bout: [(tel ? 0.2 : -0.02) * vw, (tel ? -0.28 : -0.3) * vh] },
      droite: { l: (tel ? 1.2 : 0.62) * vw, bout: [(tel ? -0.1 : 0.1) * vw, (tel ? 0.3 : 0.12) * vh] },
    },
    echelle: ((tel ? 0.2 : 0.3) * vh) / TAILLE_AVATAR,
  };
}

// Centre du plan pour qu'un point de l'image (u, v) tombe sur `cible`.
function centrer(l, ratio, uv, cible) {
  const h = l / ratio;
  return [cible[0] - (uv[0] - 0.5) * l, cible[1] + (uv[1] - 0.5) * h];
}

// Point de l'image (u, v) dans le monde, pour un plan de largeur l centré en c.
function point(l, ratio, uv, c) {
  const h = l / ratio;
  return [c[0] + (uv[0] - 0.5) * l, c[1] - (uv[1] - 0.5) * h];
}

const lerp = THREE.MathUtils.lerp;
const melange = (a, b, t) => ({ l: lerp(a.l, b.l, t), bout: [lerp(a.bout[0], b.bout[0], t), lerp(a.bout[1], b.bout[1], t)] });

// Clip Mixamo sans les pistes d'échelle, hanches bloquées en x et z : le
// déplacement est piloté par la scène, le clip ne garde que la hauteur.
function preparerClip(gltf, nom) {
  const clip = gltf.animations[0].clone();
  clip.name = nom;
  // Les os Mixamo s'appellent « mixamorig:Hips » (« mixamorigHips » une fois
  // passés par three), ceux d'Avaturn « Hips » : mêmes axes, même pose de
  // repos, il suffit d'enlever le préfixe.
  clip.tracks = clip.tracks
    .filter((t) => !t.name.endsWith(".scale"))
    .map((t) => {
      const c = t.clone();
      c.name = c.name.replace(/^mixamorig:?/, "");
      return c;
    });
  for (const t of clip.tracks) {
    if (!/^Hips\.position$/.test(t.name)) continue;
    const v = t.values.slice();
    for (let i = 0; i < v.length; i += 3) {
      v[i] = v[0];
      v[i + 1] *= ECHELLE_HANCHES;
      v[i + 2] = v[2];
    }
    t.values = v;
  }
  return clip;
}

function Main({ cote, etat, texture }) {
  const ref = useRef();
  const ratio = texture.image.width / texture.image.height;
  const { viewport } = useThree();

  useFrame(({ clock }) => {
    const m = mise(viewport.width, viewport.height);
    const e = etat.current;
    const a = melange(m.loin[cote], m.proche[cote], e.entree);
    const p = melange(a, m.repos[cote], e.zoom);
    const c = centrer(p.l, ratio, MAINS[cote].bout, p.bout);
    // Léger flottement, comme des mains suspendues dans le ciel.
    const t = clock.elapsedTime;
    const flotte = 0.012 * viewport.height * Math.sin(t * 0.9 + (cote === "gauche" ? 0 : 2));
    ref.current.position.set(c[0], c[1] + flotte, cote === "gauche" ? -0.2 : -0.4);
    ref.current.scale.set(p.l, p.l / ratio, 1);
    ref.current.rotation.z = 0.03 * Math.sin(t * 0.6 + (cote === "gauche" ? 1 : 0));
  });

  return (
    <mesh ref={ref}>
      <planeGeometry />
      {/* Images éclairées en plein jour : la teinte les passe sous la lune. */}
      <meshBasicMaterial map={texture} color={TEINTE_LUNE} transparent toneMapped={false} depthWrite={false} />
    </mesh>
  );
}

// MacBook dessiné en code : quelques boîtes arrondies suffisent à cette
// taille, et évitent un modèle de 200 Ko.
function Portable() {
  return (
    <group>
      <RoundedBox args={[0.36, 0.014, 0.24]} radius={0.006} smoothness={2}>
        <meshStandardMaterial color="#d6d8dc" metalness={0.6} roughness={0.35} />
      </RoundedBox>
      {/* Charnière côté caméra : Kader voit l'écran, nous le dos du capot. */}
      <group position={[0, 0.007, 0.12]} rotation={[0.26, 0, 0]}>
        <RoundedBox args={[0.36, 0.22, 0.008]} radius={0.006} smoothness={2} position={[0, 0.11, 0]}>
          <meshStandardMaterial color="#d6d8dc" metalness={0.6} roughness={0.35} />
        </RoundedBox>
        <mesh position={[0, 0.11, -0.0045]} rotation={[0, Math.PI, 0]}>
          <planeGeometry args={[0.33, 0.19]} />
          <meshBasicMaterial color="#9fb6d6" toneMapped={false} />
        </mesh>
      </group>
    </group>
  );
}

function Kader({ etat, gauche, onPret, onFin }) {
  const groupe = useRef();
  const portable = useRef();
  const lueur = useRef();
  const { viewport } = useThree();
  const { scene } = useGLTF(FICHIERS.avatar);
  const saut = useGLTF(FICHIERS.saut);
  const assis = useGLTF(FICHIERS.assis);
  const tape = useGLTF(FICHIERS.tape);
  const clips = useMemo(
    () => [preparerClip(saut, "saut"), preparerClip(assis, "assis"), preparerClip(tape, "tape")],
    [saut, assis, tape]
  );
  const { actions } = useAnimations(clips, groupe);
  const ratioG = gauche.image.width / gauche.image.height;

  // La chorégraphie : une timeline GSAP qui fait avancer `etat`, et des
  // appels qui lancent les clips au bon moment.
  useEffect(() => {
    const e = etat.current;
    const jouer = (nom, avant, boucle, depuis = 0) => {
      const a = actions[nom];
      a.reset();
      a.time = depuis;
      a.setLoop(boucle ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);
      a.clampWhenFinished = !boucle;
      if (avant) a.crossFadeFrom(actions[avant], 0.3, false);
      a.play();
    };
    // Jumping Down : élan de 0,2 à 0,5 s, en l'air jusqu'à 1,6 s, accroupi à
    // l'atterrissage vers 1,75 s. Le déplacement d'une main à l'autre couvre
    // exactement l'élan et le vol.
    const dAssis = clips[1].duration;
    const tl = gsap.timeline({ delay: 0.5 });
    tl.to(e, { entree: 1, duration: 1.6, ease: "power3.out" })
      .to(e, { zoom: 1, duration: 1, ease: "power2.inOut" }, "+=0.7")
      .call(() => jouer("saut", null, false, 0.2), null, "+=0.1")
      .to(e, { apparait: 1, duration: 0.3, ease: "power2.out" }, "<")
      .to(e, { saut: 1, duration: 1.4, ease: "none" }, "<+0.15")
      .call(() => jouer("assis", "saut"), null, "+=0.15")
      .to(e, { assis: 1, duration: dAssis * 0.85, ease: "power1.inOut" }, "<")
      .call(() => jouer("tape", "assis", true))
      .to(e, { portable: 1, duration: 0.45, ease: "back.out(2)" }, "<")
      .call(onFin, null, "+=2.2");
    onPret();
    return () => tl.kill();
    // Une seule fois, au montage : la scène est déjà chargée ici.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useFrame(() => {
    const m = mise(viewport.width, viewport.height);
    const e = etat.current;
    const g = m.repos.gauche;
    const d = m.repos.droite;
    const siege = point(g.l, ratioG, MAINS.gauche.siege, centrer(g.l, ratioG, MAINS.gauche.bout, g.bout));
    const S = m.echelle;
    // Pieds sur le rebord du clip = bout du doigt de la main du haut.
    const depart = [d.bout[0], d.bout[1] - REBORD_SAUT * ECHELLE_HANCHES * S];
    const k = groupe.current;
    k.visible = e.apparait > 0;
    // Il apparaît au bout du doigt en grandissant, saute, et le clip fait
    // le bond pendant que la scène l'amène sur la main du bas (chute qui
    // accélère). Une fois posé, il descend en s'asseyant : ses jambes
    // pendent sous le doigt.
    const chute = e.saut * e.saut;
    // Pas de glissade pendant l'élan : il ne quitte le doigt qu'au décollage.
    const vol = THREE.MathUtils.smoothstep(e.saut, 0.12, 1);
    k.position.set(
      lerp(depart[0], siege[0], vol),
      lerp(depart[1], siege[1], chute) - e.assis * HANCHES_ASSIS * S,
      0.3
    );
    k.scale.setScalar(S * Math.max(0.0001, e.apparait));
    k.rotation.y = lerp(-1.2, 0.35, e.assis);
    portable.current.visible = e.portable > 0;
    portable.current.scale.setScalar(Math.max(0.0001, e.portable));
    // Toujours présente, éteinte avant l'ordinateur : ajouter une lumière en
    // cours de route ferait recompiler les matériaux, donc un à-coup.
    lueur.current.intensity = LUEUR_ECRAN * e.portable;
  });

  return (
    <group ref={groupe}>
      <primitive object={scene} />
      {/* Placé sous les doigts du clip « Typing », mesurés en pleine frappe :
          bouts des doigts entre z = 0,55 et 0,66, jamais sous y = 0,68,
          centre des mains vers x = -0,03. Plus près du corps, les mains
          passaient à travers l'écran. */}
      <group ref={portable} position={[-0.03, 0.67, 0.58]} rotation={[0.04, 0, 0]}>
        <Portable />
      </group>
      {/* Lueur de l'écran sur le visage et les mains. Sans atténuation
          (decay 0) : sinon les mains, collées à l'écran, sont brûlées
          bien avant que le visage reçoive quoi que ce soit. */}
      <pointLight ref={lueur} position={[-0.03, 0.8, 0.66]} intensity={0} decay={0} distance={1.5} color="#b8d0ff" />
    </group>
  );
}

function Scene({ onPret, onFin }) {
  const etat = useRef({ entree: 0, zoom: 0, apparait: 0, saut: 0, assis: 0, portable: 0 });
  const [gauche, droite] = useTexture([MAINS.gauche.src, MAINS.droite.src], (t) =>
    t.forEach((x) => { x.colorSpace = THREE.SRGBColorSpace; x.anisotropy = 4; })
  );
  return (
    <>
      {/* Clair de lune, venu d'en haut à gauche comme la lune du ciel. */}
      <hemisphereLight args={["#8fa3cc", "#1a1d2a", 0.9]} />
      <directionalLight position={[-4, 6, 3]} intensity={1.4} color="#cdd8ff" />
      <Main cote="gauche" etat={etat} texture={gauche} />
      <Main cote="droite" etat={etat} texture={droite} />
      <Kader etat={etat} gauche={gauche} onPret={onPret} onFin={onFin} />
    </>
  );
}

// Relaie la vraie progression du chargement au compteur d'index.html.
function Compteur() {
  const { progress } = useProgress();
  useEffect(() => {
    window.__pctReel = true;
    const el = document.getElementById("ouverture-pct");
    if (el) el.textContent = String(Math.round(40 + progress * 0.6)).padStart(3, "0");
  }, [progress]);
  return null;
}

function Abandon({ onFin }) {
  useEffect(() => onFin(), [onFin]);
  return null;
}

export default function Ouverture3D() {
  const { t } = useLang();
  const [fini, setFini] = useState(false);
  const [noir, setNoir] = useState(false);
  const pret = useRef(false);

  // Fin normale : le ciel passe au noir, puis le rideau (noir lui aussi) part.
  const finir = useCallback(() => {
    setNoir(true);
    setTimeout(() => {
      window.__lancerRideau?.();
      setFini(true);
    }, 400);
  }, []);
  // Échec (modèle introuvable, WebGL refusé, rendu logiciel) : rideau direct.
  const abandonner = useCallback(() => {
    window.__lancerRideau?.();
    setFini(true);
  }, []);

  const surPret = useCallback(() => {
    pret.current = true;
    const el = document.getElementById("ouverture-pct");
    if (el) el.textContent = "100";
    document.getElementById("ouverture")?.classList.add("ouverture-prete");
  }, []);

  useEffect(() => {
    // Passé par le visiteur (clic, touche) : index.html a déjà tout retiré.
    const passe = () => setFini(true);
    window.addEventListener("intro-fin", passe);
    // Réseau trop lent : on n'attend pas plus de 12 s pour les modèles.
    const secours = setTimeout(() => { if (!pret.current) abandonner(); }, 12000);
    return () => {
      window.removeEventListener("intro-fin", passe);
      clearTimeout(secours);
    };
  }, [abandonner]);

  if (fini) return null;

  return (
    <div className="fixed inset-0 z-[10000]">
      {/* Décor pur : seul le bouton Passer est annoncé. */}
      <div className="ouverture-ciel absolute inset-0" aria-hidden="true" />
      <SceneErrorBoundary fallback={<Abandon onFin={abandonner} />}>
        <Canvas
          camera={{ position: [0, 0, 10], fov: 35 }}
          dpr={[1, 1.75]}
          gl={{ alpha: true, antialias: true, powerPreference: "high-performance" }}
          onCreated={({ gl }) => {
            // Rendu logiciel (pas de carte graphique) : la scène saccaderait.
            const ctx = gl.getContext();
            const info = ctx.getExtension("WEBGL_debug_renderer_info");
            const nom = info ? ctx.getParameter(info.UNMASKED_RENDERER_WEBGL) : "";
            if (/swiftshader|llvmpipe|software/i.test(nom)) abandonner();
          }}
        >
          <Compteur />
          <Suspense fallback={null}>
            <Scene onPret={surPret} onFin={finir} />
          </Suspense>
        </Canvas>
      </SceneErrorBoundary>
      <div aria-hidden="true" className={`absolute inset-0 bg-black pointer-events-none transition-opacity duration-[400ms] ease-out ${noir ? "opacity-100" : "opacity-0"}`} />
      <button
        type="button"
        onClick={() => window.__passerIntro?.()}
        className="absolute bottom-5 right-5 min-h-11 rounded-full border border-white/20 bg-black/40 px-5 text-sm font-medium text-accent backdrop-blur transition-[transform,background-color] duration-150 ease-out hover:bg-black/60 active:scale-[0.96] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        {t.ouverture.passer}
      </button>
    </div>
  );
}

Object.values(FICHIERS).forEach((f) => useGLTF.preload(f));
