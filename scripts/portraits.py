"""Run blender -b -t 3 -P scripts/portraits.py from repo root. Convert PNGs to WebP."""
import bpy as b, math as m, re, json, os
from mathutils import Vector
scene=b.context.scene
scene.render.engine='CYCLES'
scene.cycles.samples=20
scene.cycles.use_denoising=False
scene.cycles.max_bounces=3
scene.render.film_transparent=True
scene.render.resolution_x=scene.render.resolution_y=320
scene.render.resolution_percentage=100
scene.world.color=(.38,.4,.46)
scene.view_settings.look='AgX - Medium High Contrast'
def material(hex,metal=.55,rough=.28,light=0):
    mat=b.data.materials.new(hex)
    mat.use_nodes=True
    p=mat.node_tree.nodes.get('Principled BSDF').inputs
    color=[(int(hex[i:i+2],16)/255)**2.2 for i in (0,2,4)]+[1]
    p['Base Color'].default_value=color
    p['Metallic'].default_value=metal
    p['Roughness'].default_value=rough
    p['Emission Color'].default_value=color
    p['Emission Strength'].default_value=light
    return mat
dark=material('111526',.48)
glass=material('041322',.25,.17)
silver=material('d6e0ef',.89,.21)
eye=material('73ffff',0,.3,4)
gold=material('ffb627',.72,.2)
leaf=material('79ed53',.25)
def shape(pos,size,mat,angle=0,edge=0):
    if edge: b.ops.mesh.primitive_cube_add(location=pos)
    else: b.ops.mesh.primitive_uv_sphere_add(location=pos)
    obj=b.context.object
    obj.scale=size
    b.ops.object.transform_apply(location=False,rotation=False,scale=True)
    if edge:
        mod=obj.modifiers.new('fillet','BEVEL')
        mod.width=edge
        mod.segments=8
        obj.modifiers.new('normals','WEIGHTED_NORMAL')
    else: b.ops.object.shade_smooth()
    obj.rotation_euler.y=angle
    obj.data.materials.append(mat)
    return obj
def ball(x,y,z,r,mat): return shape((x,y,z),(r,r,r),mat)
def rod(x,y,z,w,h,mat,a=0):return shape((x,y,z),(w,w,h),mat,a,w*.7)
def aim(o):o.rotation_euler=(Vector((0,0,1.55))-o.location).to_track_quat('-Z','Y').to_euler()
looks={i:(c,p) for i,c,p in re.findall(r"'([^']+)': \['#(\w+)', '#\w+', '(\w+)'\]",open('public/app.js').read())}
ids=[a['id'] for a in json.load(open('public/crew.json'))['agents']]
for i in sorted(ids,key=lambda x:x not in ['astra','codex','muse']):
    path=os.path.abspath('../renders/'+i+'.png')
    if os.path.exists(path):continue
    b.ops.object.select_all(action='SELECT')
    b.ops.object.delete()
    color,prop=looks[i]
    shell=material(color,.64,.245)
    b.ops.object.camera_add(location=(1.75 if ids.index(i)%2 else -1.75,-10,3.3))
    scene.camera=b.context.object
    aim(scene.camera)
    scene.camera.data.type='ORTHO'
    scene.camera.data.ortho_scale=3.72
    for x,y,z,power,size in [(-4,-4,6,720,4),(3,-4,2,220,3),(2,2,5,1000,3),(-4,1,2,400,2)]:
        b.ops.object.light_add(type='AREA',location=(x,y,z))
        l=b.context.object
        aim(l)
        l.data.energy=power
        l.data.size=size
    shape((0,0,.75),(.68,.51,.71),shell)
    for s in (-1,1):
        shape((s*.39,-.08,.22),(.33,.43,.22),shell)
        shape((s*.72,-.05,.82),(.21,.28,.39),shell,-s*.38)
        shape((s*1.02,0,1.98),(.24,.43,.44),dark)
        shape((s*1.12,0,1.98),(.21,.415,.405),shell)
    ball(0,-.49,.77,.158,dark)
    ball(0,-.58,.78,.102,silver)
    shape((0,0,1.99),(1.11,.83,.97),shell)
    shape((0,-.54,1.98),(.957,.406,.69),silver)
    shape((0,-.59,1.98),(.938,.41,.66),glass)
    for s in (-1,1):
        for j in range(-5,6):
            ball(s*.37+j*.026,-.983+s*j*.005,2.04-(j/5)**2*(.061 if ids.index(i)%3 else 0),.048,eye)
    shape((0,-1,1.9),(.082,.02,.024),eye)
    if prop=='star':
        for j in (-1,0,1):
            b.ops.mesh.primitive_cone_add(vertices=5,radius1=.246,depth=.49,location=(j*.29,0,3.07))
            b.context.object.rotation_euler.y=j*.44
            b.context.object.data.materials.append(gold)
        rod(1,-.65,1.09,.04,.39,gold,.35)
        for j in range(5):
            a=j*1.257
            shape((1.12+.14*m.sin(a),-.65,1.44+.14*m.cos(a)),(.104,.12,.2),gold,a)
    else:
        rod(0,0,3.02,.042,.2,silver)
        ball(0,0,3.25,.13,shell)
    if prop=='music':
        for j in range(-10,11):
            ball(1.15*m.sin(j*.14),0,2+1.04*m.cos(j*.14),.091,dark)
        for j in (0,1):
            rod(.91+j*.35,-.71,1.08,.042,.27,shell)
            ball(.83+j*.35,-.71,.82,.132,shell)
        rod(1.08,-.71,1.35,.056,.22,shell,1.5)
    elif prop=='detective':
        rod(1,-.69,1,.088,.54,silver,.44)
        for j in range(-10,11):
            a=j*.212
            ball(1.2+.224*m.sin(a),-.69,1.55-.224*m.cos(a),.078,silver)
    elif prop=='garden':
        rod(.97,-.64,.86,.21,.22,material('dd7443'))
        for s in (-1,1):shape((.97+s*.14,-.64,1.22),(.12,.09,.244),leaf,s*.78)
    elif prop=='coffee':
        rod(.94,-.65,1,.241,.25,material('fff6e8',.1))
        shape((.94,-.65,1.245),(.18,.18,.016),dark)
        for j in range(14):ball(1.14+.17*m.sin(j*.24),-.65,1+.137*m.cos(j*.24),.035,silver)
    elif prop in ['paper','pilot']:
        shape((1,-.72,1.11),(.26,.038,.39),silver,.46,.02)
        for j in range(3):rod(1.04-j*.05,-.77,1.25-j*.096,.016,.17,dark,2.03)
    elif prop=='builder':
        rod(1,-.7,1,.067,.44,gold,.42)
        rod(1.17,-.7,1.4,.123,.32,silver,2)
    elif prop=='orb':ball(.94,-.6,1.18,.29,eye)
    elif prop=='sleep':shape((.88,-.64,1),(.37,.24,.38),silver,.46,.19)
    ball(.826,-.55,.78,.186,shell)
    scene.render.filepath=path
    b.ops.render.render(write_still=True)
