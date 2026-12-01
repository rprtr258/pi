# Performance Optimization

## Profiling First

```csharp
using UnityEngine.Profiling;

public class PerformanceMonitor : MonoBehaviour {
  private void Update() {
    // CPU profiling
    Profiler.BeginSample("Enemy AI Update");
    UpdateEnemyAI();
    Profiler.EndSample();

    // Memory profiling
    long allocatedMemory = Profiler.GetTotalAllocatedMemoryLong();
    long reservedMemory = Profiler.GetTotalReservedMemoryLong();

    // FPS calculation
    float fps = 1.0f / Time.unscaledDeltaTime;
  }
}
```

## Memory Optimization

```csharp
// BAD: Allocates garbage every frame
void Update() {
  string status = "Health: " + health + " / " + maxHealth; // Boxing + allocation
  Vector3 direction = transform.position - target.position; // Allocation
  var enemies = GameObject.FindGameObjectsWithTag("Enemy"); // Allocation
}

// GOOD: Zero allocations
private StringBuilder statusBuilder = new StringBuilder(50);
private Vector3 directionCache;
private List<Enemy> enemyCache = new List<Enemy>(100);

void Update() {
  // Reuse StringBuilder
  statusBuilder.Clear();
  statusBuilder.Append("Health: ").Append(health).Append(" / ").Append(maxHealth);

  // Reuse Vector3
  directionCache = transform.position - target.position;

  // Cache references (done in Start)
  foreach (var enemy in enemyCache) {
    enemy.UpdateLogic();
  }
}
```

## Draw Call Batching

```csharp
// Static batching (for non-moving objects)
public class StaticBatchHelper : MonoBehaviour {
  void Start() {
    // Mark objects as static in Inspector OR
    GameObject[] staticObjects = GameObject.FindGameObjectsWithTag("StaticProp");
    StaticBatchingUtility.Combine(staticObjects, gameObject);
  }
}

// Dynamic batching requirements:
// - Same material
// - Vertex count < 300
// - Same scale (non-uniform scale breaks batching)
// - No lightmaps

// GPU Instancing (for many identical objects)
// Add to shader: #pragma multi_compile_instancing
// Add to material: Enable GPU Instancing checkbox
// Use Graphics.DrawMeshInstanced or Graphics.RenderMeshInstanced
```

## LOD (Level of Detail) System

```csharp
using UnityEngine;

public class LODSetup : MonoBehaviour {
  void SetupLOD() {
    LODGroup lodGroup = gameObject.AddComponent<LODGroup>();

    // LOD 0: 0% - 60% screen height (high detail)
    LOD[] lods = new LOD[3];
    lods[0] = new LOD(0.6f, GetRenderers("LOD0"));

    // LOD 1: 60% - 30% screen height (medium detail)
    lods[1] = new LOD(0.3f, GetRenderers("LOD1"));

    // LOD 2: 30% - 10% screen height (low detail)
    lods[2] = new LOD(0.1f, GetRenderers("LOD2"));

    lodGroup.SetLODs(lods);
    lodGroup.RecalculateBounds();
  }

  private Renderer[] GetRenderers(string lodName) {
    // Return renderers for specific LOD level
    return transform.Find(lodName).GetComponentsInChildren<Renderer>();
  }
}
```

## Occlusion Culling

```csharp
// Setup in Unity:
// 1. Mark static objects as "Occluder Static" and "Occludee Static"
// 2. Window > Rendering > Occlusion Culling
// 3. Bake occlusion data

// Runtime check
public class OcclusionCheck : MonoBehaviour {
  private Camera mainCamera;

  void Start() {
    mainCamera = Camera.main;
  }

  void Update() {
    // Check if object is visible to camera
    Plane[] planes = GeometryUtility.CalculateFrustumPlanes(mainCamera);
    Bounds bounds = GetComponent<Renderer>().bounds;

    if (GeometryUtility.TestPlanesAABB(planes, bounds)) {
      // Object is in camera frustum
      UpdateVisibleObject();
    }
  }
}
```

## Object Pooling (Performance-Focused)

```csharp
public class OptimizedPool<T> where T : Component {
  private readonly Stack<T> available = new Stack<T>();
  private readonly HashSet<T> inUse = new HashSet<T>();
  private readonly T prefab;
  private readonly Transform parent;

  public OptimizedPool(T prefab, int initialSize, Transform parent = null) {
    this.prefab = prefab;
    this.parent = parent;

    // Pre-warm pool
    for (int i = 0; i < initialSize; i++) {
      T instance = Object.Instantiate(prefab, parent);
      instance.gameObject.SetActive(false);
      available.Push(instance);
    }
  }

  public T Get() {
    T instance;

    if (available.Count > 0) {
      instance = available.Pop();
    } else {
      // Pool exhausted, create new
      instance = Object.Instantiate(prefab, parent);
    }

    instance.gameObject.SetActive(true);
    inUse.Add(instance);
    return instance;
  }

  public void Return(T instance) {
    if (inUse.Remove(instance)) {
      instance.gameObject.SetActive(false);
      available.Push(instance);
    }
  }

  public void Clear() {
    foreach (var instance in inUse)
      Object.Destroy(instance.gameObject);

    foreach (var instance in available)
      Object.Destroy(instance.gameObject);

    inUse.Clear();
    available.Clear();
  }
}
```

## Physics Optimization

```csharp
public class PhysicsOptimization : MonoBehaviour {
  void Start() {
    // Use layers for collision filtering
    // Edit > Project Settings > Physics > Layer Collision Matrix

    // Use trigger colliders when possible (cheaper than collision)
    // Use simple collider shapes (sphere, box > capsule > mesh)

    // Disable unnecessary physics
    Rigidbody rb = GetComponent<Rigidbody>();
    rb.sleepThreshold = 0.1f; // Allow sleeping
    rb.interpolation = RigidbodyInterpolation.None; // Only if needed

    // Use fixed timestep wisely
    // Edit > Project Settings > Time > Fixed Timestep (default 0.02 = 50 fps)
  }

  // Raycasts: cache and limit
  private RaycastHit hitInfo;
  private float raycastInterval = 0.1f;
  private float nextRaycast;

  void Update() {
    if (Time.time >= nextRaycast) {
      // Use layers to filter raycasts
      int layerMask = 1 << LayerMask.NameToLayer("Ground");

      if (Physics.Raycast(transform.position, Vector3.down, out hitInfo, 10f, layerMask)) {
        // Process hit
      }

      nextRaycast = Time.time + raycastInterval;
    }
  }
}
```

## Texture and Material Optimization

```csharp
// Texture atlasing
public class TextureAtlas : MonoBehaviour {
  // Combine multiple textures into one atlas
  // Reduces draw calls significantly
  // Use Sprite Atlas or Texture Packer

  void PackTextures() {
    Texture2D[] textures = new Texture2D[10]; // Your textures
    Texture2D atlas = new Texture2D(2048, 2048);

    // Pack textures into atlas
    Rect[] uvs = atlas.PackTextures(textures, 2, 2048);

    // Update UV coordinates on meshes
  }
}

// Material sharing
public class MaterialSharing : MonoBehaviour {
  void Start() {
    // BAD: Creates material instance
    Renderer renderer = GetComponent<Renderer>();
    renderer.material.color = Color.red; // Breaks batching!

    // GOOD: Share material
    Material sharedMat = renderer.sharedMaterial;
    // Modify material asset directly (affects all instances)
  }
}
```

## Update Optimization

```csharp
// Stagger updates to reduce per-frame cost
public class StaggeredUpdate : MonoBehaviour {
  private static int updateOffset = 0;
  private int myOffset;

  void Start() {
    myOffset = updateOffset++;
  }

  void Update() {
    // Only update every 5th frame, staggered
    if ((Time.frameCount + myOffset) % 5 == 0) {
      ExpensiveUpdate();
    }
  }

  void ExpensiveUpdate() {
    // AI logic, pathfinding, etc.
  }
}

// Distance-based update rates
public class DistanceBasedUpdate : MonoBehaviour {
  private Transform player;
  private float updateInterval;
  private float nextUpdate;

  void Update() {
    if (Time.time < nextUpdate) return;

    float distance = Vector3.Distance(transform.position, player.position);

    // Update more frequently when close
    if (distance < 10f)
      updateInterval = 0.05f; // 20 fps
    else if (distance < 50f)
      updateInterval = 0.1f; // 10 fps
    else
      updateInterval = 0.5f; // 2 fps

    PerformUpdate();
    nextUpdate = Time.time + updateInterval;
  }
}
```

## Async Loading

```csharp
using UnityEngine.SceneManagement;
using System.Collections;

public class AsyncLoader : MonoBehaviour {
  public IEnumerator LoadSceneAsync(string sceneName) {
    AsyncOperation asyncLoad = SceneManager.LoadSceneAsync(sceneName);
    asyncLoad.allowSceneActivation = false;

    while (!asyncLoad.isDone) {
      // Loading progress
      float progress = Mathf.Clamp01(asyncLoad.progress / 0.9f);

      // When ready, activate
      if (asyncLoad.progress >= 0.9f) {
        // Wait for player input or fade completion
        yield return new WaitForSeconds(1f);
        asyncLoad.allowSceneActivation = true;
      }

      yield return null;
    }
  }

  public IEnumerator LoadAssetAsync<T>(string path) where T : Object {
    ResourceRequest request = Resources.LoadAsync<T>(path);

    while (!request.isDone) {
      yield return null;
    }

    T asset = request.asset as T;
    // Use asset
  }
}
```

## Performance Checklist

**Target: 60 FPS (16.67ms per frame)**

CPU Budget:
- Game logic: 5-7ms
- Rendering: 3-5ms
- Physics: 2-3ms
- Scripts: 2-3ms

Optimization priorities:
1. Profile first (Profiler, Frame Debugger)
2. Reduce draw calls (batching, instancing)
3. Optimize expensive Update loops
4. Use object pooling
5. Implement LOD systems
6. Enable occlusion culling
7. Optimize texture sizes and compression
8. Minimize garbage collection (allocations)
9. Use async loading
10. Implement distance-based update rates


























---
name: blazing-rust
description: Profile and optimize Rust runtime performance with reproducible benchmarks. Use whenever someone wants Rust code faster or leaner (slow functions, latency or throughput regressions, allocation churn, CPU hot spots, async stalls), even if nothing has been measured yet. The skill measures first, pushes the bottleneck toward the hardware limit, and stops at correctness, soundness, and security limits.
---

Make the measured bottleneck as fast as the hardware allows without breaking behavior, soundness, or security. Do not stop at the first win. Among candidates whose results are within the noise of each other, keep the simplest; more code is acceptable when it buys a gain beyond the noise.

## Measure before editing

1. Identify the workload, target metric, and correctness constraints. Read the hot path and its callers. Respect the project's toolchain, minimum supported Rust version, features, and deployment targets. An explanation request authorizes measurement and profiling, not edits. A diagnosis stops once the cause is confirmed: two or three small sizes to show the growth rate, or one profile. Do not run the slow case at full size; extrapolate from the trend and say so. Pushing toward the floor (steps 4 and 5) applies only when the task asks for a faster version.
2. Capture a baseline with the project's optimized production profile, usually `release`. Record the input, exact command, toolchain, flags, CPU, and thread count. Use realistic input sizes and distributions, including small and adverse cases.
3. Estimate the floor: the time the operation would take at the relevant hardware limit, such as bytes moved over cache or memory bandwidth, or operations over instruction throughput. The gap between the baseline and the floor shows how much headroom tuning can win. Then find what limits performance. Profile CPU time, allocations, I/O, or lock waits as appropriate. For async stalls, inspect task scheduling and queue growth with runtime-aware tracing. Use existing tools first; [the profiling section](references/techniques.md#profiling) lists common ones and how to keep symbols in release builds. If profiling is unavailable, use targeted measurements and state the limits of the evidence.
4. State a hypothesis and make one measurable change. Run focused correctness tests and repeat the same benchmark. Verify the result in the full workload before claiming a user-visible improvement.
5. Keep each supported gain, then profile again and treat what now dominates as the next target. Undo only your unsuccessful edits, preserving unrelated work. Keep pushing until the target is met, the operation runs near its floor, the remaining cost is outside the code, or every remaining candidate crosses a line in [Push within these lines](#push-within-these-lines). When you stop, report the remaining gap to the floor and the next candidate you did not take, with its expected gain.

## Make the benchmark credible

- Separate setup, compilation, input generation, and process startup from the operation unless they belong in the target metric. Consume results. For microbenchmarks, use the benchmark library's optimizer barriers or `std::hint::black_box` on inputs and outputs. These barriers are best effort, so inspect implausible results.
- Compare equivalent work and outputs. Keep toolchain, profile, features, allocator, CPU settings, and thread count fixed unless one is the variable under test. Warm up when measuring steady state. Measure cold starts separately when relevant.
- Repeat runs and report sample count, median, and variability. Alternate baseline and candidate runs when drift matters. A difference within the noise does not establish a win.
- Match metrics to the task. For services, measure p95/p99 latency at a stated load, throughput, errors, and resource use. Check that reduced latency did not come from dropped work or a growing queue.
- Reuse existing benchmarks. Add a small regression case when new logic needs one. Do not install tools, add dependencies, or change build settings without the task's authorization. Never invent measurements.

## Choose changes from evidence

Start with unnecessary work and algorithms. Consider lower-level changes only when the remaining bottleneck calls for them. Read the matching section of [the technique guide](references/techniques.md) when a measured bottleneck needs more detail.

| Observed cost | Candidate change and checks |
| --- | --- |
| Repeated scans or computation | Improve the algorithm or collection choice. Remove duplicate parsing, sorting, serialization, and lookups. Account for cache invalidation and memory if caching helps. |
| Allocation or copying | Borrow `&str` and slices, move owned values, reuse buffers, and reserve credible capacities. Try `clone_from` when replacing an allocated value. Avoid intermediate collections. `clone` may be cheap for shared handles, so measure its cost. |
| Collection lookups | Use borrowed keys and entry APIs where they avoid repeated work. Compare dense vectors or sorted data when the access pattern fits. Preserve collision-attack resistance for untrusted keys when changing hashers. |
| Sorting or removal | Use `select_nth_unstable` for selection, `sort_unstable` when equal-element order is irrelevant, and `sort_by_cached_key` for expensive keys. Use `swap_remove` only when element order is irrelevant. |
| Cache misses or large values | Compare arrays of structures with structures of arrays. Check `size_of`, `align_of`, and cache misses. Inline storage can increase copying. Consider boxing rare large enum payloads, accounting for allocations and indirection. |
| Small hot calls or loops | Prefer ordinary iteration. Help the compiler remove bounds checks with slices, iteration, or range assertions. Inspect optimized assembly before inlining or unrolling. Test empty inputs, tails, overflow, and code size. |
| Text search | Reuse compiled regexes and request only needed match information. Compare specialized byte searches when encoding semantics permit. Avoid rebuilding search state inside hot loops. |
| Vectorizable computation | Check auto-vectorization before explicit SIMD: inspect the hot loop's assembly before and after each change, for example with `cargo rustc --release --lib -- --emit asm` (output in `target/release/deps/*.s`). For counts and sums, try narrow lanes (`u8` or `u16` accumulators flushed before they overflow) so the compiler keeps byte-wide vectors. Write `std::arch` intrinsics only after measuring the best safe version. Guard target-specific instructions and retain a scalar fallback. Test tails and representative CPUs. Preserve alignment, bounds, and numerical behavior. |
| Independent CPU work | Compare serial execution with bounded parallelism. Measure scheduling cost, contention, bandwidth, thread count, and total CPU consumption. Tune task size only when overhead matters. Preserve reduction semantics. |
| I/O or async stalls | Reuse line buffers, batch small I/O, and handle flush errors. Preserve latency, newline handling, and durability. Keep blocking or heavy CPU work off async workers. Bound concurrency and queues. Preserve ordering, backpressure, and cancellation. |
| Build or code-generation limits | Compare existing settings with thin LTO. Test fat LTO and `codegen-units = 1` separately before combining. Include build time and binary size. Use CPU-specific flags only when deployment hardware permits them. |

## Push within these lines

Push as far as these lines allow. A candidate that crosses one is reported with its measured gain, not shipped.

- **Behavior.** Keep public APIs, error handling, validation, ordering, serialization, and FFI contracts intact. Preserve integer overflow and floating-point behavior. Results must stay identical on every input, including adverse ones. A fast path that narrows input handling, such as ASCII-only splitting, needs a fallback that keeps the original results. Enum representation or variant order can change layout and discriminants; neither guarantees a smaller or faster enum.
- **Soundness.** Try safe Rust first. Keep unsafe code only when it beats the best safe version by more than the noise, with explicit safety invariants, a portable fallback, and focused tests. Use Miri or sanitizers where supported and relevant, and do not treat passing tests as proof of soundness.
- **Security.** Never trade validation, bounds checks on untrusted input, or collision-attack resistance for untrusted keys for benchmark speed.
- **Resource contract.** Adding threads, global state, or memory growth changes what callers pay for. Apply parallelism where the program already owns its threads. In library code, leave the choice to the caller and report the measured multicore gain.
- **Project scope.** New dependencies, build settings, and installed tools need the task's authorization. Without it, measure or estimate their gain where you can and report it.

## Report the result

State the bottleneck, change, and keep-or-revert decision. Include reproducible commands, before/after results with variability, relevant allocation or memory figures, correctness checks, and trade-offs. Distinguish multicore wall-clock gains from single-core efficiency. Name unmeasured claims and unchecked platforms.
