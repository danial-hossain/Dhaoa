# Mobile end-to-end test (Playwright, emulated Android phone, landscape): touch joystick, look drag,
# action buttons, map open/close, rotate hint. Run against a server: python3 test/mobile.test.py http://127.0.0.1:3000/
import asyncio, json
from playwright.async_api import async_playwright
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(args=['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader'])
        ctx = await b.new_context(viewport={'width':915,'height':412}, device_scale_factor=2, is_mobile=True, has_touch=True,
            user_agent='Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36')
        pg = await ctx.new_page(); logs=[]
        await pg.route('**/fonts.googleapis.com/**', lambda r: r.abort())
        pg.on('pageerror', lambda e: logs.append('PAGEERR '+str(e)))
        await pg.goto('' + (__import__('sys').argv[1] if len(__import__('sys').argv) > 1 else 'http://127.0.0.1:3000/') + ''); await asyncio.sleep(5)
        await pg.screenshot(path='test-results/m_lobby.png')
        await pg.fill('#name','Danial'); await pg.tap('#bquick'); await asyncio.sleep(1.5)
        await pg.screenshot(path='test-results/m_room.png')
        await pg.wait_for_selector('#hud:not([hidden])', timeout=30000); await asyncio.sleep(6)
        cdp = await ctx.new_cdp_session(pg)
        pos0 = await pg.evaluate('({x:__dhaoa.ctl.x,z:__dhaoa.ctl.z,yaw:__dhaoa.ctl.yaw})')
        async def touch(t, pts): await cdp.send('Input.dispatchTouchEvent', {'type': t, 'touchPoints': pts})
        # joystick: thumb down at (140,300), push up
        await touch('touchStart', [{'x':140,'y':300,'id':1}])
        for i in range(1,8): await touch('touchMove', [{'x':140,'y':300-8*i,'id':1}]); await asyncio.sleep(0.03)
        # second finger looks right while walking
        await touch('touchStart', [{'x':140,'y':244,'id':1},{'x':650,'y':200,'id':2}])
        for i in range(1,10): await touch('touchMove', [{'x':140,'y':244,'id':1},{'x':650+12*i,'y':200,'id':2}]); await asyncio.sleep(0.03)
        await asyncio.sleep(1.5)
        await pg.screenshot(path='test-results/m_game.png')
        await touch('touchEnd', [])
        pos1 = await pg.evaluate('({x:__dhaoa.ctl.x,z:__dhaoa.ctl.z,yaw:__dhaoa.ctl.yaw})')
        await pg.tap('#tsprint'); sprint = await pg.evaluate('__dhaoa.ctl.touch.sprint')
        await pg.tap('#tcrouch'); crouch = await pg.evaluate('__dhaoa.ctl.crouch')
        await pg.tap('#tmap'); await asyncio.sleep(0.8); await pg.screenshot(path='test-results/m_map.png'); mapOpen = await pg.is_visible('#bigmap')
        await pg.tap('#bmapclose'); await asyncio.sleep(0.3); mapClosed = not await pg.is_visible('#bigmap')
        # portrait
        await pg.set_viewport_size({'width':412,'height':915}); await asyncio.sleep(0.8); await pg.screenshot(path='test-results/m_portrait.png')
        rot = await pg.is_visible('#rotate')
        print(json.dumps({'moved_m': round(((pos1['x']-pos0['x'])**2+(pos1['z']-pos0['z'])**2)**.5,2), 'yaw_change': round(pos1['yaw']-pos0['yaw'],2), 'sprint':sprint,'crouch':crouch,'mapOpen':mapOpen,'mapClosed':mapClosed,'rotateHint':rot,'logs':logs[-5:]}))
        await b.close()
asyncio.run(main())
