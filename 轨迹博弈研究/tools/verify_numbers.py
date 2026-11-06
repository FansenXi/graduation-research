"""Compare recorded numeric payloads with explicit floating-point tolerances."""
import math


def assert_payload(actual,expected,path='payload',absolute=1e-8,relative=1e-10):
    if isinstance(actual,bool) or isinstance(expected,bool):
        assert type(actual) is type(expected) and actual==expected,path
    elif isinstance(actual,(int,float)) and isinstance(expected,(int,float)):
        assert math.isfinite(actual) and math.isfinite(expected),path
        assert math.isclose(actual,expected,abs_tol=absolute,rel_tol=relative),(path,actual,expected)
    elif isinstance(actual,dict) and isinstance(expected,dict):
        assert actual.keys()==expected.keys(),(path,'keys')
        for key in actual:assert_payload(actual[key],expected[key],path+'.'+str(key),absolute,relative)
    elif isinstance(actual,(list,tuple)) and isinstance(expected,(list,tuple)):
        assert len(actual)==len(expected),(path,'length')
        for i,(a,b) in enumerate(zip(actual,expected)):assert_payload(a,b,f'{path}[{i}]',absolute,relative)
    else:assert type(actual) is type(expected) and actual==expected,(path,actual,expected)
