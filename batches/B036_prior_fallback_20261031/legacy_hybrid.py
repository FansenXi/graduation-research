"""Switch an all-overlap learned plan to a zero-overlap motion-reference action."""
from learned_planning import Scene, choose as learned_choose
from planning import choose as motion_choose


def choose(scene, method, config=None, proposal_speed_mps=None, public=None, models=None):
    if method not in ['mlp_conditional','mlp_conditional_cv_fallback']:
        raise ValueError('Registered frozen conditional or conditional/CV fallback method required')
    learned, options = learned_choose(scene,'mlp_conditional',config,proposal_speed_mps,public,models)
    if method == 'mlp_conditional': return learned, options
    def overlap(option): return any(h['collision_exposure_s'] > 0. for h in option['cost']['hypotheses'])
    all_overlap = all(overlap(option) for option in options)
    selected = learned; effective = options; reason = 'learned_candidate_set_has_zero_overlap_option'
    cv_options = []
    if all_overlap:
        _, cv_options = motion_choose(scene,'cv',config,proposal_speed_mps)
        assert [x['candidate'] for x in cv_options] == [x['candidate'] for x in options]
        eligible = [option for option in cv_options if not overlap(option)]
        if eligible:
            selected = min(eligible,key=lambda x:x['cost']['total']);effective=cv_options;reason='motion_reference_zero_overlap_action'
        else: reason='both_predictors_have_no_zero_overlap_action'
    active = reason == 'motion_reference_zero_overlap_action'
    metadata={**learned['metadata'],'predictor':'mlp_conditional_cv_fallback',
              'effective_predictor':'cv' if active else 'mlp_conditional',
              'fallback':{'all_learned_candidates_predict_overlap':all_overlap,'active':active,'reason':reason,
                          'reference_scope':'Complete6second nominal candidate; same measured state and candidate/cost functions.',
                          'original_learned_choice':learned['candidate'].name,
                          'learned_candidate_costs':{x['candidate'].name:x['cost'] for x in options},
                          'eligible_CV_candidate_names':[x['candidate'].name for x in cv_options if not overlap(x)]}}
    return {**selected,'metadata':metadata},effective
