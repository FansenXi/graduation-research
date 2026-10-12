import copy
from pathlib import Path
import sys
import unittest
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from report_confirmation import validate_evidence
from confirmation_contract import paired_counts


def fixture():
    names=['profile-serial','profile-serial-repeat','profile-2','profile-4','repeat-1','repeat-2']
    phases={}
    state={'completed':True,'stage':'complete','confirmation_accessed':False,'formal_rollouts':80,
           'execution':{'task':'stove','sha256':'exec'},'identities':{p:{'sha256':p} for p in ('parent','child')}}
    for name in names:
        indices=[14,20,29] if name.startswith('profile') else list(range(10,30))
        jobs=[];results=[];grouped={}
        for policy in ('parent','child'):
            job=name+'-'+policy
            rows=[{'initial_state_id':i,'seed':i,'initial_state_sha256':str(i),'phase':name,
                   'task':'stove','policy_sha256':policy,'execution_config_sha256':'exec',
                   'status':'success','success':True,'repeat_id':int(name[-1]) if name.startswith('repeat') else None} for i in indices]
            grouped[policy]=rows
            jobs.append({'id':job,'policy':policy,'indices':indices})
            results.append({'job':job,'rows':rows})
        phases[name]={'jobs':jobs,'results':results,'counts':paired_counts(**grouped)}
    state['repeat_results']=[{'round':i,'counts':phases[f'repeat-{i}']['counts'],'stability':{p:{'stable':True} for p in ('parent','child')}} for i in (1,2)]
    return state,phases


class ReportIntegrityTests(unittest.TestCase):
    def test_complete_evidence_passes(self):validate_evidence(*fixture())

    def test_missing_phase_cannot_claim_complete(self):
        state,phases=fixture();del phases['repeat-2']
        with self.assertRaises(ValueError):validate_evidence(state,phases)

    def test_tampered_counts_or_identity_rejected(self):
        for field,value in [('policy_sha256','different-model'),('execution_config_sha256','different-execution'),('initial_state_id',99),('success',False)]:
            state,phases=fixture();phases['repeat-1']['results'][0]['rows'][0][field]=value
            with self.subTest(field=field),self.assertRaises(ValueError):validate_evidence(state,phases)
        state,phases=fixture();phases['repeat-1']['counts']['n11']=0
        with self.assertRaises(ValueError):validate_evidence(state,phases)
