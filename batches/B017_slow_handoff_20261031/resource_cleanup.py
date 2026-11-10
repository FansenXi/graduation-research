"""Bounded RPC cleanup without advancing a synchronous world after sensor removal."""
import traceback


def cleanup(client,carla,owned,adapter=None,timeout_s=10.,restore_timeout_s=120.):
    errors=[];responses=[]
    def capture(stage,operation):
        try:return operation()
        except Exception:
            errors.append({'stage':stage,'error':traceback.format_exc()});return None
    capture('set_cleanup_timeout',lambda:client.set_timeout(timeout_s))
    try:
        if adapter is not None:capture('model_sensor_cleanup',lambda:adapter.close(client))
        for actor in reversed(owned):
            def stop(a=actor):
                if isinstance(a,carla.Sensor) and a.is_listening():a.stop()
            capture('stop_actor_'+str(actor.id),stop)
        if owned:
            received=capture('destroy_owned_without_tick',lambda:client.apply_batch_sync([carla.command.DestroyActor(a.id) for a in reversed(owned)],False))
            if received is not None:
                responses=[{'actor_id':getattr(r,'actor_id',None),'error':getattr(r,'error','')} for r in received]
                for response in responses:
                    if response['error']:errors.append({'stage':'destroy_response','error':response['error'],'actor_id':response['actor_id']})
    finally:capture('restore_timeout',lambda:client.set_timeout(restore_timeout_s))
    return {'status':'passed' if not errors else 'failed','requested_world_tick':False,
        'cleanup_timeout_s':timeout_s,'owned_actor_ids':[a.id for a in owned],'responses':responses,'errors':errors}
