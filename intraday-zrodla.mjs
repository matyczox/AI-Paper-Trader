import {watchX} from './x.mjs'
import {snapshotObservations} from './opcje.mjs'
import {watchSubstack} from './substack.mjs'
// The runner starts these independent public reads in the background.
export function sessionSources(now,_report,{onSocial}={}) {
    const social=watchX(now)
    if(onSocial) social.then(onSocial).catch(error=>console.error('Archiwum aktywności X · '+error.message))
    const posts=result=>result.accounts.flatMap(a=>a.posts.slice(0,3).map(p=>({handle:a.handle,url:p.url,
        text:p.text?.slice(0,600),publishedAt:p.publishedAt,tags:p.tags??[],optionObservation:p.optionObservation}))).slice(0,16)
    return {
        x:social.then(r=>({value:posts(r),errors:r.errors,covered:r.accounts.length})),
        options:social.then(r=>({value:snapshotObservations(r).slice(0,24),
            errors:Object.fromEntries(Object.entries(r.errors).filter(([id])=>['thenewmoney_app','jtsla4','lista'].includes(id))),
            covered:r.accounts.filter(a=>['thenewmoney_app','jtsla4'].includes(a.handle)).length})),
        substack:watchSubstack(now,3).then(r=>({value:r.accounts.flatMap(a=>a.posts.slice(0,2).map(p=>({
            handle:a.handle,title:p.title,url:p.url,publishedAt:p.publishedAt}))).slice(0,8),
            errors:r.errors,covered:r.accounts.length})),
    }
}

