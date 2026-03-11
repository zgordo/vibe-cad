import cadquery as cq

outer_r = 190
lip_t = 10
barrel_h = 75
hub_r = 55
hub_h = 72
n_spokes = 5
bolt_pcd = 35
n_bolts = 5

# ── Barrel ────────────────────────────────────────────────────────────────────
barrel = (
    cq.Workplane("XY")
    .cylinder(barrel_h, outer_r)
    .cut(cq.Workplane("XY").cylinder(barrel_h, outer_r - lip_t))
)

bead_in = (
    cq.Workplane("XY")
    .cylinder(9, outer_r + 7)
    .cut(cq.Workplane("XY").cylinder(9, outer_r - 2))
    .translate([0, 0, -(barrel_h/2 - 5)])
)
bead_out = (
    cq.Workplane("XY")
    .cylinder(9, outer_r + 7)
    .cut(cq.Workplane("XY").cylinder(9, outer_r - 2))
    .translate([0, 0, (barrel_h/2 - 5)])
)
well = (
    cq.Workplane("XY")
    .cylinder(30, outer_r - lip_t)
    .cut(cq.Workplane("XY").cylinder(30, outer_r - lip_t - 6))
)
barrel = barrel.union(bead_in).union(bead_out).union(well)

# ── Hub ───────────────────────────────────────────────────────────────────────
hub = (
    cq.Workplane("XY")
    .cylinder(hub_h, hub_r)
    .cut(cq.Workplane("XY").cylinder(hub_h, hub_r - 12))
)
hub = hub.faces(">Z").workplane().circle(14).cutThruAll()

def lug_boss():
    return (
        cq.Workplane("XY")
        .cylinder(hub_h + 10, 11)
        .cut(cq.Workplane("XY").cylinder(hub_h + 10, 5.5))
        .translate([0, bolt_pcd, 0])
    )

bosses = lug_boss()
for i in range(1, n_bolts):
    bosses = bosses.union(lug_boss().rotate([0,0,0],[0,0,1], i * 360/n_bolts))
hub = hub.union(bosses)
hub = hub.faces(">Z").chamfer(2.5)

# ── Spokes ────────────────────────────────────────────────────────────────────
# Each spoke is TWO blades side by side with a deep trench between them
# Blade profile: tall narrow trapezoid, extruded and filleted

spoke_len   = outer_r - lip_t - hub_r - 8   # radial length of spoke
spoke_z_h   = 32                              # height (axial thickness)
blade_w     = 14                              # each blade width
gap         = 10                              # gap between twin blades
offset      = (blade_w + gap) / 2            # centre offset of each blade

def make_blade(off_y):
    # Tapered profile: wide at rim, narrower at hub
    pts = [
        (-blade_w/2,           hub_r + 4),
        (-blade_w/2 - 8,       outer_r - lip_t - 5),
        ( blade_w/2 + 8,       outer_r - lip_t - 5),
        ( blade_w/2,           hub_r + 4),
    ]
    blade = (
        cq.Workplane("XY")
        .polyline(pts).close()
        .extrude(spoke_z_h)
        .translate([off_y, 0, -spoke_z_h/2])
    )
    # Lightening slot down the blade centre
    slot_pts = [
        (-blade_w/2 + 4,       hub_r + 18),
        (-blade_w/2 - 2,       outer_r - lip_t - 18),
        ( blade_w/2 + 2,       outer_r - lip_t - 18),
        ( blade_w/2 - 4,       hub_r + 18),
    ]
    slot = (
        cq.Workplane("XY")
        .polyline(slot_pts).close()
        .extrude(spoke_z_h - 10)
        .translate([off_y, 0, -(spoke_z_h - 10)/2 + 3])
    )
    return blade.cut(slot)

def make_spoke():
    b1 = make_blade(-offset)
    b2 = make_blade( offset)
    # Bridge connecting two blades at hub end
    bridge = (
        cq.Workplane("XY")
        .box(blade_w*2 + gap + 16, 14, spoke_z_h - 8)
        .translate([0, hub_r + 11, 0])
    )
    # Bridge at rim end
    bridge_rim = (
        cq.Workplane("XY")
        .box(blade_w*2 + gap + 32, 12, spoke_z_h - 12)
        .translate([0, outer_r - lip_t - 11, 0])
    )
    spoke = b1.union(b2).union(bridge).union(bridge_rim)
    return spoke

spokes = make_spoke()
for i in range(1, n_spokes):
    spokes = spokes.union(make_spoke().rotate([0,0,0],[0,0,1], i * 360/n_spokes))

# ── Face disc ─────────────────────────────────────────────────────────────────
face = (
    cq.Workplane("XY")
    .cylinder(5, outer_r - lip_t - 3)
    .cut(cq.Workplane("XY").cylinder(5, hub_r - 6))
    .translate([0, 0, spoke_z_h/2 - 2])
)

# Machined step ring on face (recessed)
step_ring = (
    cq.Workplane("XY")
    .cylinder(3, outer_r - lip_t - 16)
    .cut(cq.Workplane("XY").cylinder(3, outer_r - lip_t - 30))
    .translate([0, 0, spoke_z_h/2 + 1.5])
)

inner_ring = (
    cq.Workplane("XY")
    .cylinder(3, hub_r + 28)
    .cut(cq.Workplane("XY").cylinder(3, hub_r + 16))
    .translate([0, 0, spoke_z_h/2 + 1.5])
)

# ── Ventilation holes between spokes ─────────────────────────────────────────
vent_mid_r = (hub_r + outer_r - lip_t) / 2 - 8
vent_r = 30

def vent():
    return (
        cq.Workplane("XY")
        .cylinder(spoke_z_h + 20, vent_r)
        .translate([0, vent_mid_r, 0])
    )

vents = vent()
for i in range(1, n_spokes):
    vents = vents.union(vent().rotate([0,0,0],[0,0,1], i * 360/n_spokes + 360/(n_spokes*2)))

# ── Centre cap recess ─────────────────────────────────────────────────────────
cap = (
    cq.Workplane("XY")
    .cylinder(7, hub_r - 14)
    .translate([0, 0, hub_h/2 - 3.5])
)

# ── Assemble ──────────────────────────────────────────────────────────────────
result = (
    barrel
    .union(hub)
    .union(spokes)
    .union(face)
    .union(step_ring)
    .union(inner_ring)
    .cut(vents)
    .cut(cap)
)

show_object(result)