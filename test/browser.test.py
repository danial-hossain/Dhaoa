# Multi-browser test: N real Chromium clients (WebGL via SwiftShader) join one room on the production server.
import asyncio, sys, json
from playwright.async_api import async_playwright
URL = sys.argv[1]; N = int(sys.argv[2]); OUT = sys.argv[3]; WAIT_END = sys.argv[4] == '1'
async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader','--autoplay-policy=no-user-gesture-required'])
        pages, logs = [], []
        for i in range(N):
            ctx = await b.new_context(viewport={'width': 1200, 'height': 720})
            pg = await ctx.new_page()
            await pg.route('**/fonts.googleapis.com/**', lambda r: r.abort())
            pg.on('console', lambda m, i=i: logs.append(f'[{i}] {m.type}: {m.text}') if m.type in ('error','warning') else None)
            pg.on('pageerror', lambda e, i=i: logs.append(f'[{i}] PAGEERROR {e}'))
            await pg.goto(URL); pages.append(pg)
        await asyncio.sleep(4)
        await pages[0].fill('#name', 'Danial'); await pages[0].click('#bcreate')
        await pages[0].wait_for_selector('#room:not([hidden])', timeout=10000)
        code = (await pages[0].inner_text('#rcode')).strip()
        for i, pg in enumerate(pages[1:], 1):
            await pg.fill('#name', f'Bot{i}'); await pg.fill('#code', code); await pg.click('#bjoin')
            await pg.wait_for_selector('#room:not([hidden])', timeout=10000)
        await asyncio.sleep(1)
        await pages[0].screenshot(path=f'{OUT}/lobby.png')
        await pages[0].select_option('#mode', 'quick'); await asyncio.sleep(0.5)
        await pages[0].click('#bstart')
        await asyncio.sleep(6)
        roles = [await pg.inner_text('#role') for pg in pages]
        for i, pg in enumerate(pages): await pg.screenshot(path=f'{OUT}/start_{i}.png')
        # everyone runs forward for a bit
        for pg in pages: await pg.keyboard.down('KeyW')
        await asyncio.sleep(3)
        for pg in pages: await pg.keyboard.up('KeyW')
        await asyncio.sleep(8)
        for i, pg in enumerate(pages): await pg.screenshot(path=f'{OUT}/mid_{i}.png')
        feeds = [await pg.inner_text('#feed') for pg in pages]
        hud = [await pg.inner_text('#clock') for pg in pages]
        ended = False
        if WAIT_END:
            try:
                await pages[0].wait_for_selector('#results:not([hidden])', timeout=200000); ended = True
                await asyncio.sleep(1)
                for i, pg in enumerate(pages): await pg.screenshot(path=f'{OUT}/end_{i}.png')
            except Exception as e: logs.append('no end: ' + str(e))
        res = await pages[0].inner_text('#results') if ended else ''
        print(json.dumps({'code': code, 'roles': roles, 'feeds': feeds, 'hud': hud, 'ended': ended, 'results': res, 'logs': logs[-40:]}, ensure_ascii=False, indent=1))
        await b.close()
asyncio.run(main())
