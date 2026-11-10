"""Keep small arithmetic noise distinct from changed risk, types or dimensions."""
from verify_numbers import assert_payload

assert_payload({'states':[(1.,2.)],'weight':.25,'enabled':True},{'states':[[1.+1e-11,2.]],'weight':.25,'enabled':True})
for actual,expected in [({'risk':.2},{'risk':.4}),({'weight':.25},{'weight':.5}),([1.,2.],[1.]),
                        ({'flag':True},{'flag':1}),({'a':1.},{'b':1.}),(float('nan'),0.)]:
    try:assert_payload(actual,expected)
    except AssertionError:pass
    else:raise AssertionError('A changed scientific payload was accepted')
print('passed: small arithmetic noise, changed risk/weights, shape, booleans and finite values')
