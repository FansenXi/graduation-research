"""Bounded RPC cleanup without advancing a synchronous world after sensor removal."""
import traceback


def cleanup(client,carla,owned,adapter=None,timeout_s=10.,restore_timeout_s=120.):
    errors=[];responses=[];live=[];already_absent=[]
    def capture(stage,operation):
        try:return operation()
        except Exception:
            errors.append({'stage':stage,'error':traceback.format_exc()});return None
    capture('set_cleanup_timeout',lambda:client.set_timeout(timeout_s))
    try:
        if adapter is not None:capture('model_sensor_cleanup',lambda:adapter.close(client))
        for actor in reversed(owned):
            alive=capture('check_actor_'+str(actor.id),lambda a=actor:getattr(a,'is_alive',True))
            if alive is False:
                already_absent.append(actor.id);continue
            live.append(actor)
            def stop(a=actor):
                if isinstance(a,carla.Sensor) and a.is_listening():a.stop()
            capture('stop_actor_'+str(actor.id),stop)
        if live:
            received=capture('destroy_owned_without_tick',lambda:client.apply_batch_sync([carla.command.DestroyActor(a.id) for a in live],False))
            if received is not None:
                for actor,response in zip(live,received):
                    entry={'requested_actor_id':actor.id,'actor_id':getattr(response,'actor_id',None),'error':getattr(response,'error','')}
                    if entry['error']=='unable to destroy actor: not found':
                        already_absent.append(actor.id);entry['already_absent_acknowledged']=True
                    elif entry['error']:errors.append({'stage':'destroy_response','error':entry['error'],'requested_actor_id':actor.id,'actor_id':entry['actor_id']})
                    responses.append(entry)
                if len(received)!=len(live):errors.append({'stage':'destroy_response_count','expected':len(live),'received':len(received)})
    finally:capture('restore_timeout',lambda:client.set_timeout(restore_timeout_s))
    return {'status':'passed' if not errors else 'failed','requested_world_tick':False,
        'cleanup_timeout_s':timeout_s,'owned_actor_ids':[a.id for a in owned],'already_absent_actor_ids':already_absent,'responses':responses,'errors':errors}
