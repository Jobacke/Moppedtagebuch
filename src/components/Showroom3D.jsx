import React, { useEffect, useRef, useState, useCallback } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RotateCw, Pause, RotateCcw, Upload, Compass, Box } from 'lucide-react';
import { useDocument } from '../hooks/useFirestore';

const DEFAULT_MODEL_URL = `${import.meta.env.BASE_URL}models/versys-1000-se.glb`;

const CAMERA_PRESETS = [
    { id: 'hero', label: 'Vorne', pos: [2.55, 1.38, 2.55], target: [0, 0.72, 0] },
    { id: 'side', label: 'Seite', pos: [3.35, 1.05, 0.05], target: [0, 0.72, 0] },
    { id: 'rear', label: 'Heck', pos: [-2.25, 1.32, -2.55], target: [0, 0.72, 0] },
    { id: 'top', label: 'Oben', pos: [0.05, 3.85, 0.9], target: [0, 0.55, 0] },
];

const Showroom3D = () => {
    const { data: techData } = useDocument('technical_data');
    const mountRef = useRef(null);
    const fileInputRef = useRef(null);

    const sceneRef = useRef(null);
    const controlsRef = useRef(null);
    const cameraRef = useRef(null);
    const bikePivotRef = useRef(null);
    const leanGroupRef = useRef(null);
    const animCameraTargetRef = useRef(null);
    const autoRotateRef = useRef(true);
    const leanDegRef = useRef(0);
    const objectUrlRef = useRef(null);

    const [autoRotate, setAutoRotate] = useState(true);
    const [activePreset, setActivePreset] = useState('hero');
    const [leanDeg, setLeanDeg] = useState(0);
    const [loadState, setLoadState] = useState({ loading: true, pct: 0, error: '' });
    const [customModelName, setCustomModelName] = useState('');

    useEffect(() => {
        autoRotateRef.current = autoRotate;
    }, [autoRotate]);

    useEffect(() => {
        leanDegRef.current = leanDeg;
    }, [leanDeg]);

    const loadGlbIntoScene = useCallback((url, displayName = '') => {
        const leanGroup = leanGroupRef.current;
        const renderer = sceneRef.current?.renderer;
        if (!leanGroup) return;

        setLoadState({ loading: true, pct: 5, error: '' });

        const loader = new GLTFLoader();
        loader.setCrossOrigin('anonymous');
        loader.load(
            url,
            (gltf) => {
                const model = gltf.scene;
                model.rotation.y = 0;

                const maxAniso = renderer?.capabilities?.getMaxAnisotropy
                    ? Math.min(8, renderer.capabilities.getMaxAnisotropy())
                    : 4;

                const fallbackMat = new THREE.MeshPhysicalMaterial({
                    color: 0x2a3038,
                    metalness: 0.72,
                    roughness: 0.24,
                    clearcoat: 1.0,
                    clearcoatRoughness: 0.1,
                });

                model.traverse((child) => {
                    if (!child.isMesh) return;
                    child.castShadow = true;
                    child.receiveShadow = true;
                    const mat = child.material;
                    if (mat && mat.map) {
                        mat.map.colorSpace = THREE.SRGBColorSpace;
                        mat.map.anisotropy = maxAniso;
                        mat.map.needsUpdate = true;
                        mat.roughness = 0.54;
                        mat.metalness = 0.12;
                        mat.side = THREE.DoubleSide;
                        mat.needsUpdate = true;
                    } else if (!mat) {
                        child.material = fallbackMat;
                    }
                });

                const box = new THREE.Box3().setFromObject(model);
                const size = box.getSize(new THREE.Vector3());
                const maxDim = Math.max(size.x, size.y, size.z) || 1;
                const scale = 2.42 / maxDim;
                model.scale.setScalar(scale);

                box.setFromObject(model);
                const center = box.getCenter(new THREE.Vector3());
                model.position.set(-center.x, -box.min.y, -center.z);

                // Alte Geometrien sauber entfernen
                while (leanGroup.children.length > 0) {
                    const old = leanGroup.children[0];
                    leanGroup.remove(old);
                    old.traverse((node) => {
                        if (node.geometry) node.geometry.dispose();
                        if (node.material) {
                            const mats = Array.isArray(node.material) ? node.material : [node.material];
                            mats.forEach((m) => {
                                if (m.map) m.map.dispose();
                                m.dispose();
                            });
                        }
                    });
                }

                leanGroup.add(model);
                setCustomModelName(displayName);
                setLoadState({ loading: false, pct: 100, error: '' });
            },
            (xhr) => {
                if (xhr && xhr.total) {
                    const pct = Math.min(99, Math.round((xhr.loaded / xhr.total) * 100));
                    setLoadState((prev) => ({ ...prev, loading: true, pct }));
                }
            },
            (err) => {
                console.error('Showroom GLB Fehler:', err);
                setLoadState({
                    loading: false,
                    pct: 0,
                    error: '3D-Modell konnte nicht geladen werden. Bitte prüfe die .glb-Datei.',
                });
            }
        );
    }, []);

    useEffect(() => {
        const container = mountRef.current;
        if (!container) return undefined;

        const width = container.clientWidth || 360;
        const height = container.clientHeight || 420;

        const scene = new THREE.Scene();

        const camera = new THREE.PerspectiveCamera(36, width / height, 0.05, 50);
        camera.position.set(...CAMERA_PRESETS[0].pos);
        cameraRef.current = camera;

        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.setSize(width, height);
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.18;
        renderer.shadowMap.enabled = true;
        renderer.shadowMap.type = THREE.PCFSoftShadowMap;
        container.innerHTML = '';
        container.appendChild(renderer.domElement);

        // 3-Punkt Studio-Beleuchtung für Anthrazit-Metallic & Scaniverse Fototextur
        const hemi = new THREE.HemisphereLight(0xf3f6fa, 0x1a1e24, 1.35);
        scene.add(hemi);

        const keyLight = new THREE.DirectionalLight(0xffffff, 1.85);
        keyLight.position.set(4.2, 6.2, 4.5);
        keyLight.castShadow = true;
        keyLight.shadow.mapSize.width = 1024;
        keyLight.shadow.mapSize.height = 1024;
        keyLight.shadow.camera.near = 1;
        keyLight.shadow.camera.far = 16;
        keyLight.shadow.camera.left = -2.8;
        keyLight.shadow.camera.right = 2.8;
        keyLight.shadow.camera.top = 2.8;
        keyLight.shadow.camera.bottom = -2.8;
        keyLight.shadow.bias = -0.0005;
        scene.add(keyLight);

        const rimLight = new THREE.DirectionalLight(0xbfd8ff, 0.95);
        rimLight.position.set(-4.0, 3.4, -3.5);
        scene.add(rimLight);

        const fillLight = new THREE.DirectionalLight(0xfff1dc, 0.65);
        fillLight.position.set(-3.0, 1.8, 3.2);
        scene.add(fillLight);

        // Studio-Drehteller (Anthrazit + Chrome-Ring)
        const stageGroup = new THREE.Group();
        const plinthGeo = new THREE.CylinderGeometry(1.75, 1.86, 0.14, 72);
        const plinthMat = new THREE.MeshStandardMaterial({
            color: 0x181b20,
            metalness: 0.45,
            roughness: 0.38,
        });
        const plinth = new THREE.Mesh(plinthGeo, plinthMat);
        plinth.position.y = -0.072;
        plinth.receiveShadow = true;
        stageGroup.add(plinth);

        const topDiscGeo = new THREE.CircleGeometry(1.73, 72);
        const topDiscMat = new THREE.MeshStandardMaterial({
            color: 0x20242b,
            metalness: 0.32,
            roughness: 0.46,
        });
        const topDisc = new THREE.Mesh(topDiscGeo, topDiscMat);
        topDisc.rotation.x = -Math.PI / 2;
        topDisc.position.y = -0.001;
        topDisc.receiveShadow = true;
        stageGroup.add(topDisc);

        const ringGeo = new THREE.TorusGeometry(1.74, 0.014, 16, 96);
        const ringMat = new THREE.MeshStandardMaterial({
            color: 0xd4dae2,
            metalness: 0.88,
            roughness: 0.18,
        });
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.rotation.x = Math.PI / 2;
        ring.position.y = 0.002;
        stageGroup.add(ring);

        const innerRingGeo = new THREE.RingGeometry(1.36, 1.375, 72);
        const innerRingMat = new THREE.MeshBasicMaterial({
            color: 0xdfe3e8,
            transparent: true,
            opacity: 0.22,
            side: THREE.DoubleSide,
        });
        const innerRing = new THREE.Mesh(innerRingGeo, innerRingMat);
        innerRing.rotation.x = -Math.PI / 2;
        innerRing.position.y = 0.002;
        stageGroup.add(innerRing);

        scene.add(stageGroup);

        // Bike Pivot + Lean Group
        const bikePivot = new THREE.Group();
        const leanGroup = new THREE.Group();
        bikePivot.add(leanGroup);
        scene.add(bikePivot);
        bikePivotRef.current = bikePivot;
        leanGroupRef.current = leanGroup;

        // OrbitControls
        const controls = new OrbitControls(camera, renderer.domElement);
        controls.target.set(...CAMERA_PRESETS[0].target);
        controls.enableDamping = true;
        controls.dampingFactor = 0.07;
        controls.enablePan = false;
        controls.minDistance = 1.85;
        controls.maxDistance = 6.2;
        controls.minPolarAngle = 0.14;
        controls.maxPolarAngle = Math.PI / 2 - 0.04;
        controls.rotateSpeed = 0.78;
        controls.zoomSpeed = 0.85;
        controls.update();
        controlsRef.current = controls;

        const pauseAutoOnInteract = () => {
            animCameraTargetRef.current = null;
            if (autoRotateRef.current) {
                autoRotateRef.current = false;
                setAutoRotate(false);
            }
        };
        controls.addEventListener('start', pauseAutoOnInteract);

        sceneRef.current = { scene, renderer };
        loadGlbIntoScene(DEFAULT_MODEL_URL);

        // Resize handling
        const handleResize = () => {
            if (!container) return;
            const w = container.clientWidth || 360;
            const h = container.clientHeight || 420;
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
            renderer.setSize(w, h);
        };
        const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(handleResize) : null;
        ro?.observe(container);
        window.addEventListener('resize', handleResize);

        let rafId = 0;
        let lastTime = performance.now();
        let currentLeanRad = 0;

        const animate = (now) => {
            rafId = requestAnimationFrame(animate);
            const dt = Math.min(0.05, (now - lastTime) / 1000);
            lastTime = now;

            if (autoRotateRef.current && bikePivotRef.current) {
                bikePivotRef.current.rotation.y += dt * 0.34;
                stageGroup.rotation.y = bikePivotRef.current.rotation.y;
            }

            // Sanfte Schräglagen-Interpolation
            const targetLeanRad = (-leanDegRef.current * Math.PI) / 180;
            currentLeanRad += (targetLeanRad - currentLeanRad) * Math.min(1, dt * 8);
            leanGroup.rotation.z = currentLeanRad;

            // Sanfte Kamera-Preset-Fahrt
            if (animCameraTargetRef.current) {
                const { pos, target } = animCameraTargetRef.current;
                camera.position.lerp(pos, Math.min(1, dt * 6));
                controls.target.lerp(target, Math.min(1, dt * 6));
                if (camera.position.distanceTo(pos) < 0.02) {
                    camera.position.copy(pos);
                    controls.target.copy(target);
                    animCameraTargetRef.current = null;
                }
            }

            controls.update();
            renderer.render(scene, camera);
        };
        rafId = requestAnimationFrame(animate);

        return () => {
            cancelAnimationFrame(rafId);
            controls.removeEventListener('start', pauseAutoOnInteract);
            controls.dispose();
            ro?.disconnect();
            window.removeEventListener('resize', handleResize);
            if (objectUrlRef.current) {
                URL.revokeObjectURL(objectUrlRef.current);
                objectUrlRef.current = null;
            }
            renderer.dispose();
            sceneRef.current = null;
        };
    }, [loadGlbIntoScene]);

    const applyPreset = (preset) => {
        setActivePreset(preset.id);
        if (bikePivotRef.current) {
            bikePivotRef.current.rotation.y = 0;
        }
        animCameraTargetRef.current = {
            pos: new THREE.Vector3(...preset.pos),
            target: new THREE.Vector3(...preset.target),
        };
    };

    const handleResetView = () => {
        setLeanDeg(0);
        setAutoRotate(true);
        applyPreset(CAMERA_PRESETS[0]);
    };

    const handleLocalGlbSelected = (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        if (objectUrlRef.current) URL.revokeObjectURL(objectUrlRef.current);
        const url = URL.createObjectURL(file);
        objectUrlRef.current = url;
        setLeanDeg(0);
        loadGlbIntoScene(url, file.name);
    };

    const handleRestoreDefaultModel = () => {
        if (objectUrlRef.current) {
            URL.revokeObjectURL(objectUrlRef.current);
            objectUrlRef.current = null;
        }
        setLeanDeg(0);
        loadGlbIntoScene(DEFAULT_MODEL_URL, '');
    };

    const bikeTitle = customModelName || techData?.model || 'Versys 1000 SE';
    const plate = techData?.licensePlate || 'M-N 594';

    return (
        <div className="showroom-wrap fade-in">
            <input
                ref={fileInputRef}
                type="file"
                accept=".glb,.gltf,model/gltf-binary"
                onChange={handleLocalGlbSelected}
                style={{ display: 'none' }}
            />

            <div className="card showroom-card">
                <div className="showroom-head">
                    <div>
                        <h2 className="showroom-title">
                            <Box size={18} className="icon-green" />
                            <span>{bikeTitle}</span>
                        </h2>
                        <p className="showroom-sub">
                            360° drehen mit Finger/Maus · Zoomen mit 2 Fingern oder Mausrad
                        </p>
                    </div>
                    <span className="plate-badge" style={{ flexShrink: 0, whiteSpace: 'nowrap' }}>{plate}</span>
                </div>

                {/* Interaktive 3D-Bühne */}
                <div className="showroom-stage">
                    <div ref={mountRef} className="showroom-canvas-host" aria-label="Interaktives 3D-Modell der Kawasaki Versys 1000 SE" />

                    {loadState.loading && (
                        <div className="showroom-loader" role="status" aria-live="polite">
                            <div className="showroom-spinner" />
                            <span>
                                Lade 3D-Modell{loadState.pct > 0 ? ` (${loadState.pct} %)` : '…'}
                            </span>
                        </div>
                    )}

                    {loadState.error && (
                        <div className="showroom-error">{loadState.error}</div>
                    )}

                    {/* Floating Controls oben rechts */}
                    <div className="showroom-overlay-top">
                        <button
                            type="button"
                            className={`showroom-pill ${autoRotate ? 'is-active' : ''}`}
                            onClick={() => setAutoRotate((v) => !v)}
                            title={autoRotate ? 'Drehteller anhalten' : 'Drehteller starten'}
                        >
                            {autoRotate ? <Pause size={14} /> : <RotateCw size={14} />}
                            <span>{autoRotate ? 'Dreht' : 'Drehen'}</span>
                        </button>
                        <button
                            type="button"
                            className="showroom-pill"
                            onClick={handleResetView}
                            title="Ansicht zurücksetzen"
                        >
                            <RotateCcw size={14} />
                            <span>Reset</span>
                        </button>
                    </div>
                </div>

                {/* Kamera-Perspektiven */}
                <div className="showroom-presets" role="group" aria-label="Kamera-Ansichten">
                    {CAMERA_PRESETS.map((p) => (
                        <button
                            key={p.id}
                            type="button"
                            className={`showroom-preset-btn ${activePreset === p.id ? 'active' : ''}`}
                            onClick={() => applyPreset(p)}
                        >
                            {p.label}
                        </button>
                    ))}
                </div>

                {/* Schräglagen-Tester */}
                <div className="showroom-lean-box">
                    <div className="showroom-lean-head">
                        <span className="showroom-lean-label">
                            <Compass size={14} /> Schräglage testen
                        </span>
                        <div className="showroom-lean-right">
                            <strong className="num">
                                {leanDeg === 0 ? '0° (gerade)' : leanDeg < 0 ? `${Math.abs(leanDeg)}° Links` : `${leanDeg}° Rechts`}
                            </strong>
                            {leanDeg !== 0 && (
                                <button
                                    type="button"
                                    className="showroom-mini-btn"
                                    onClick={() => setLeanDeg(0)}
                                >
                                    0°
                                </button>
                            )}
                        </div>
                    </div>
                    <input
                        type="range"
                        min="-45"
                        max="45"
                        step="1"
                        value={leanDeg}
                        onChange={(e) => setLeanDeg(Number(e.target.value))}
                        className="showroom-lean-slider"
                        aria-label="Schräglage in Grad"
                    />
                    <div className="showroom-lean-ticks">
                        <span>45° Links</span>
                        <span>0°</span>
                        <span>45° Rechts</span>
                    </div>
                </div>

                {/* Optionale lokale .glb-Vorschau */}
                <div className="showroom-foot">
                    <button
                        type="button"
                        className="showroom-upload-btn"
                        onClick={() => fileInputRef.current?.click()}
                    >
                        <Upload size={14} />
                        <span>Anderes .glb-Modell lokal ansehen</span>
                    </button>
                    {customModelName && (
                        <button
                            type="button"
                            className="showroom-mini-btn"
                            onClick={handleRestoreDefaultModel}
                        >
                            ↺ Versys-Standard
                        </button>
                    )}
                </div>
            </div>
        </div>
    );
};

export default Showroom3D;
